"""Exercise the packaged Windows dashboard, tray mode, and the sign-in command."""
import argparse
import asyncio
from contextlib import AsyncExitStack
import ctypes as ct
from ctypes import wintypes as wt
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from time import monotonic, sleep
import secrets
import subprocess
from tempfile import TemporaryFile
import winreg

from aiohttp.test_utils import TestServer
from playwright.async_api import async_playwright, expect

from native.desktop import Desktop
from native.startup import _sign_in
from native.windows_app import RUN_KEY, follow_webview_fullscreen
from relay.__main__ import create_app
from server.app import create_app as desktop_app
from server.pairings import device_store, update


def dashboard_window():
    user = ct.WinDLL("user32")
    callback = ct.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    user.EnumWindows.argtypes = [callback, wt.LPARAM]
    user.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ct.c_int]
    user.IsWindowVisible.argtypes = [wt.HWND]
    windows = []

    @callback
    def check(handle, _):
        title = ct.create_unicode_buffer(64)
        user.GetWindowTextW(handle, title, len(title))
        if title.value == "Uniway Remote":
            windows.append((handle, bool(user.IsWindowVisible(handle))))
        return True

    user.EnumWindows(check, 0)
    return windows[0] if windows else (None, False)


async def window_is(visible):
    # The first launch includes extracting the bundled runtime and starting WebView2.
    for _ in range(300):
        handle, actual = await asyncio.to_thread(dashboard_window)
        if handle and actual == visible:
            return handle
        await asyncio.sleep(.1)
    raise AssertionError(f"Expected Windows dashboard visibility {visible}")


async def smoke(executable):
    proc = None

    async def stop():
        await asyncio.to_thread(subprocess.run, [str(executable), "--exit"], check=True, timeout=25)
        await asyncio.to_thread(proc.wait, timeout=15)

    async with AsyncExitStack() as stack:
        output = stack.enter_context(TemporaryFile())
        relay = await stack.enter_async_context(TestServer(create_app()))
        address = str(relay.make_url("/")).rstrip("/")
        env = dict(os.environ, REMOTE_RELAY_URL=address)
        handset = await stack.enter_async_context(TestServer(desktop_app("", Desktop())))
        playwright = await stack.enter_async_context(async_playwright())
        phone_browser = await playwright.chromium.launch()
        stack.push_async_callback(phone_browser.close)
        listen, dial = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        update(device_store(), "save", dict(listen=listen, dial=dial, address=address,
                                            grant="view", name="Test phone", platform="Android"))
        phone = await phone_browser.new_page()
        pair = dict(listen=dial, dial=listen, address=address, name="Test PC", platform="Windows")
        await phone.add_init_script(
            f"localStorage.setItem('rc-relay', {json.dumps(address)});"
            f"localStorage.setItem('rc-paired-devices-v1', {json.dumps(json.dumps([pair]))});"
            "window.RTCPeerConnection = undefined;"
        )
        await phone.goto(str(handset.make_url("/online.html")))

        async def connect():
            await phone.locator("#remembered button").first.click()
            await phone.locator("#action-view").click()
            await expect(phone.locator("#stage")).to_be_visible(timeout=35000)
            await expect(phone.locator("#first-picture")).to_be_hidden(timeout=20000)
            assert await phone.locator("#picture").evaluate("canvas => canvas.width") > 300

        try:
            proc = subprocess.Popen([str(executable)], env=env, stdout=output, stderr=subprocess.STDOUT)
            handle = await window_is(True)
            await connect()
            print("Packaged Windows host served its desktop to a trusted viewer.", flush=True)

            user = ct.WinDLL("user32")
            user.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
            # The title bar's X sends SC_CLOSE. A bare WM_CLOSE is treated as Task Manager closing.
            assert user.PostMessageW(handle, 0x0112, 0xF060, 0)  # WM_SYSCOMMAND / SC_CLOSE
            await window_is(False)
            assert proc.poll() is None
            await expect(phone.locator("#stage")).to_be_visible()
            await phone.locator("#viewer-tools-toggle").click()
            await phone.locator("#leave").click()
            await connect()
            await phone.locator("#viewer-tools-toggle").click()
            await phone.locator("#leave").click()
            print("The hidden dashboard accepted a fresh trusted connection.", flush=True)

            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
                startup = winreg.QueryValueEx(key, "UniwayRemote")[0]
            assert "--background" in startup
            assert _sign_in(winreg, str(executable.resolve())) == "registered"
            await stop()
            proc = subprocess.Popen(startup, env=env, stdout=output, stderr=subprocess.STDOUT)
            await window_is(False)
            await connect()
            await asyncio.to_thread(subprocess.run, [str(executable)], check=True, timeout=20)
            await window_is(True)
            print("The sign-in command started the host hidden and it reopened without a duplicate.")
        except Exception:
            output.seek(0)
            print(output.read().decode("utf-8", errors="replace"), flush=True)
            raise
        finally:
            if proc and proc.poll() is None:
                await stop()
            update(device_store(), "forget", {"listen": listen})
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
                try:
                    winreg.DeleteValue(key, "UniwayRemote")
                except FileNotFoundError:
                    pass


def smoke_fullscreen():
    import webview
    from webview.platforms import winforms

    class Dashboard(BaseHTTPRequestHandler):
        def do_GET(self):
            page = b"<title>Uniway Remote</title>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(page)))
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'")
            self.end_headers()
            self.wfile.write(page)

    with ThreadingHTTPServer(("127.0.0.1", 0), Dashboard) as server:
        serving = Thread(target=server.serve_forever, daemon=True)
        serving.start()
        try:
            url = f"http://127.0.0.1:{server.server_port}/online.html"
            window = webview.create_window("Uniway Remote", url, width=640, height=480)
            window.events.before_show += lambda: follow_webview_fullscreen(window, url)
            result = []

            def set_fullscreen(active):
                form = window.native
                control = form.browser.webview
                script = "document.documentElement.requestFullscreen()" if active else "document.exitFullscreen()"
                arguments = json.dumps({"expression": script, "userGesture": True, "awaitPromise": True})
                task = control.Invoke(winforms.Func[winforms.Object](lambda:
                    control.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", arguments)))
                response = json.loads(task.GetAwaiter().GetResult())
                assert "exceptionDetails" not in response, response
                deadline = monotonic() + 5
                while form.is_fullscreen != active and monotonic() < deadline:
                    sleep(.05)
                assert form.is_fullscreen == active

            def check():
                try:
                    assert window.events.loaded.wait(20)
                    original = (window.x, window.y, window.width, window.height)
                    set_fullscreen(True)
                    size = (window.width, window.height)
                    assert size[0] >= original[2] and size[1] >= original[3] and size != original[2:]
                    set_fullscreen(False)
                    assert (window.x, window.y, window.width, window.height) == original
                    result.append("The WebView2 dashboard entered fullscreen and restored its window.")
                except Exception as error:
                    result.append(error)
                finally:
                    window.destroy()

            webview.start(check, gui="edgechromium")
            assert result and isinstance(result[0], str), result
            print(result[0], flush=True)
        finally:
            server.shutdown()
            serving.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("executable", type=Path)
    executable = parser.parse_args().executable.resolve(strict=True)
    smoke_fullscreen()
    asyncio.run(smoke(executable))
