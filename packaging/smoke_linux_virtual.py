"""Connect a paired viewer to the installed virtual desktop without a login display."""
import asyncio
from contextlib import AsyncExitStack
import os
from pathlib import Path
import secrets
import signal
from tempfile import TemporaryDirectory

from aiohttp.test_utils import TestServer
from playwright.async_api import async_playwright, expect

from native.desktop import Desktop
from relay.__main__ import create_app as relay_app
from server.app import create_app
from server.pairings import update


async def main():
    async with AsyncExitStack() as stack:
        root = Path(stack.enter_context(TemporaryDirectory()))
        relay = await stack.enter_async_context(TestServer(relay_app()))
        address = str(relay.make_url("/")).rstrip("/")
        data = root / "data"
        a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        update(data / "RemoteControlHost/devices.sqlite3", "save",
               dict(listen=a, dial=b, name="Tablet", platform="Android", address=address, grant="control"))
        update(root / "tablet", "save",
               dict(listen=b, dial=a, name="Lab Ubuntu", platform="Linux", address=address, grant=""))
        runtime = root / "runtime"
        runtime.mkdir(mode=0o700)
        env = dict(os.environ, REMOTE_RELAY_URL=address, XDG_DATA_HOME=str(data), XDG_RUNTIME_DIR=str(runtime),
                   XDG_CONFIG_HOME=str(root / "config"), XDG_CACHE_HOME=str(root / "cache"))
        env.pop("DISPLAY", None)
        host = await asyncio.create_subprocess_exec("/usr/bin/uniway-remote-headless", "run", env=env,
                                                    start_new_session=True)
        try:
            local = await stack.enter_async_context(TestServer(create_app("smoke", Desktop(),
                                                                           device_store=root / "tablet")))
            pw = await stack.enter_async_context(async_playwright())
            browser = await pw.chromium.launch()
            stack.push_async_callback(browser.close)
            page = await browser.new_page()
            await page.goto(str(local.make_url("/online.html")) + "#host=smoke&viewerOnly=1")
            await page.locator("#remembered button").filter(has_text="Lab Ubuntu").click()
            # Xfce, WebKit and the frozen host may still be starting.
            async with asyncio.timeout(90):
                while True:
                    await page.locator("#action-connect").click()
                    try:
                        await expect(page.locator("#stage")).to_be_visible(timeout=16000)
                        break
                    except AssertionError:
                        if host.returncode is not None:
                            raise RuntimeError(f"Virtual desktop exited with {host.returncode}")
                        if await page.locator("#cancel").is_visible():
                            await page.locator("#cancel").click()
            await page.wait_for_function("""() => {
                const c = document.querySelector('#picture');
                if (c.width !== 1920 || c.height !== 1080) return false;
                return c.getContext('2d').getImageData(150, 100, 1, 1).data[3] === 255;
            }""", timeout=45000)
            await expect(page.locator("#view-mode")).to_be_hidden()
            await page.locator("#viewer-tools-toggle").click()
            await page.locator("#leave").click()
            print("Paired controller received the packaged Ubuntu virtual desktop at 1920 × 1080.")
        finally:
            if host.returncode is None:
                os.killpg(host.pid, signal.SIGTERM)
            await host.wait()


if __name__ == "__main__":
    asyncio.run(main())
