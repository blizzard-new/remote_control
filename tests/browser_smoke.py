"""Run with: python -m unittest discover -s tests -p browser_smoke.py -v"""
import asyncio
from contextlib import AsyncExitStack
import json
import os
import secrets
from pathlib import Path
from tempfile import TemporaryDirectory
import socket
import unittest

from aiohttp.test_utils import TestServer
from playwright.async_api import async_playwright, expect

from server.app import create_app
from server.__main__ import ice_configuration


class RecordingDesktop:
    """Receives inputs at the same boundary as the production OS adapter."""

    capabilities = {"control": True, "privacy": False, "width": 320, "height": 180}
    privacy_enabled = False

    def __init__(self):
        self.events = asyncio.Queue()
        self.wheel = asyncio.Queue()
        self.released = asyncio.Event()

    def apply(self, event):
        self.events.put_nowait(event)
        if event["kind"] == "wheel":
            self.wheel.put_nowait(event)

    def release(self):
        self.released.set()


# Replace only the OS screen chooser in the host page. The video encoding,
# transport, decoding, pairing flow and input data channel all run normally.
CANVAS_CAPTURE = """
navigator.mediaDevices.getDisplayMedia = async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 180;
  const ctx = canvas.getContext('2d');
  let frame = 0;
  function draw() {
    ctx.fillStyle = '#10c850';
    ctx.fillRect(0, 0, 320, 180);
    ctx.fillStyle = '#f09030';
    ctx.fillRect(frame++ % 300, 0, 20, 20);
  }
  draw();
  const timer = setInterval(draw, 60);
  const stream = canvas.captureStream(16);
  const track = stream.getVideoTracks()[0];
  const settings = track.getSettings.bind(track);
  track.getSettings = () => ({...settings(), displaySurface: 'monitor'});
  window.testCapture = track;
  window.addEventListener('pagehide', () => clearInterval(timer));
  return stream;
};
"""


async def check_decoded_video(page):
    # Verify a recognizable source pixel after multiple decoded frames.
    await page.wait_for_function("""() => {
      const video = document.getElementById('screen');
      if (video.videoWidth !== 320 || video.videoHeight !== 180 ||
          video.getVideoPlaybackQuality().totalVideoFrames < 2 || video.readyState < 2) return false;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 160, 90, 1, 1, 0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return g > 145 && r < 70 && b < 135;
    }""", timeout=20_000)


async def request_viewer(browser, url, host, name, code):
    viewer = await browser.new_page()
    await viewer.goto(url)
    await viewer.locator("#name").fill(name)
    await viewer.locator("#code").fill(code)
    await viewer.locator("#join").click()
    row = host.locator("#devices > li").filter(has_text=name)
    await expect(row).to_be_visible()
    await expect(viewer.locator("#session")).to_be_hidden()
    return viewer, row


class BrowserSmoke(unittest.IsolatedAsyncioTestCase):
    async def test_consent_stream_input_and_cleanup(self):
        desktop = RecordingDesktop()
        token = secrets.token_urlsafe(32)
        ice = ice_configuration(os.environ.get("REMOTE_ICE_SERVERS", "[]"))
        server = TestServer(create_app(token, desktop, ice))
        async with server, async_playwright() as playwright, AsyncExitStack() as sessions:
            browser = await sessions.enter_async_context(await playwright.chromium.launch(
                executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None,
                args=["--disable-background-timer-throttling", "--disable-renderer-backgrounding",
                      "--allow-loopback-in-peer-connection"],
            ))
            url = str(server.make_url("/"))
            host = await browser.new_page()
            # Install the ephemeral host credential without logging an invite URL.
            await host.add_init_script("history.replaceState(null, '', " + json.dumps("#host=" + token) + ");")
            await host.add_init_script(CANVAS_CAPTURE)
            await host.goto(url)
            await host.locator("#start").click()
            await expect(host.locator("#invite")).to_be_visible()
            code = await host.locator("#invite-code").input_value()
            await host.locator("#allow-control").check()

            rejected, row = await request_viewer(browser, url, host, "Denied", code)
            await row.get_by_role("button", name="拒絕").click()
            await expect(rejected.locator("#notice")).to_contain_text("未同意")
            self.assertTrue(await rejected.locator("#screen").evaluate("v => v.srcObject === null"))

            controller, row = await request_viewer(browser, url, host, "Controller", code)
            await row.get_by_role("button", name="允許操作").click()
            observer, observer_row = await request_viewer(browser, url, host, "Observer", code)
            await observer_row.get_by_role("button", name="允許觀看").click()
            try:
                await asyncio.gather(check_decoded_video(controller), check_decoded_video(observer))
            except Exception:
                for page in (host, controller, observer):
                    print(await page.evaluate("""() => {
                      const v = document.querySelector(document.querySelector('#host').hidden ? '#screen' : '#local-screen');
                      return {status: document.querySelector('#status').textContent,
                              notice: document.querySelector('#notice').textContent, w:v.videoWidth,
                              h:v.videoHeight, ready:v.readyState, frames:v.getVideoPlaybackQuality().totalVideoFrames};
                    }"""))
                raise
            await expect(controller.locator("#input-hint")).to_be_visible()
            await expect(observer.locator("#input-hint")).to_be_hidden()
            await expect(host.locator("#count")).to_have_text("2")

            # Inject the fractional wheel event a touchpad-capable browser emits.
            # Pixel values must survive browser → WebRTC → host → server intact.
            await controller.locator("#screen").evaluate("""v => {
              const rect = v.getBoundingClientRect();
              v.dispatchEvent(new WheelEvent('wheel', {
                cancelable: true, clientX: rect.left + rect.width / 2,
                clientY: rect.top + rect.height / 2, deltaX: -0.25, deltaY: 2.5
              }));
            }""")
            wheel = await asyncio.wait_for(desktop.wheel.get(), timeout=5)
            self.assertEqual((wheel["dx"], wheel["dy"]), (-0.25, 2.5))
            self.assertAlmostEqual(wheel["x"], 0.5, delta=0.01)
            self.assertAlmostEqual(wheel["y"], 0.5, delta=0.01)

            # The Android wrapper bypasses DOM wheel only when this hook accepts
            # the hardware event. A viewer without control has no such hook.
            await controller.bring_to_front()
            await controller.locator("#screen").scroll_into_view_if_needed()
            accepted = await controller.locator("#screen").evaluate("""v => {
              const rect = v.getBoundingClientRect();
              const port = window.visualViewport;
              return window.remoteControlAndroidWheel(
                (rect.left + rect.width / 2 - port.offsetLeft) / port.width,
                (rect.top + rect.height / 2 - port.offsetTop) / port.height,
                0.125 / port.width, -1.5 / port.height
              );
            }""")
            self.assertTrue(accepted)
            hardware_wheel = await asyncio.wait_for(desktop.wheel.get(), timeout=5)
            self.assertAlmostEqual(hardware_wheel["dx"], 0.125)
            self.assertAlmostEqual(hardware_wheel["dy"], -1.5)
            self.assertTrue(await observer.evaluate("window.remoteControlAndroidWheel === undefined"))

            await row.get_by_role("button", name="中斷連線").click()
            await expect(controller.locator("#session")).to_be_hidden()
            self.assertTrue(await controller.evaluate("window.remoteControlAndroidWheel === undefined"))
            await asyncio.wait_for(desktop.released.wait(), timeout=5)
            await expect(host.locator("#count")).to_have_text("1")
            await expect(observer.locator("#session")).to_be_visible()
            frames = await observer.locator("#screen").evaluate("v => v.getVideoPlaybackQuality().totalVideoFrames")
            await observer.wait_for_function(
                "n => document.querySelector('#screen').getVideoPlaybackQuality().totalVideoFrames > n", arg=frames
            )

            await host.locator("#stop").click()
            await expect(observer.locator("#session")).to_be_hidden()
            self.assertTrue(await observer.locator("#screen").evaluate("v => v.srcObject === null"))
            self.assertEqual(await host.evaluate("window.testCapture.readyState"), "ended")
            await expect(host.locator("#count")).to_have_text("0")


class InternetRelaySmoke(unittest.IsolatedAsyncioTestCase):
    async def test_two_apps_use_only_outbound_relay_for_approved_screen_and_input(self):
        from relay.__main__ import create_app as relay_app
        desktop = RecordingDesktop()
        secret = secrets.token_urlsafe(32)
        state = TemporaryDirectory()
        self.addCleanup(state.cleanup)
        host_db, viewer_db = (Path(state.name) / n for n in ("host.db","viewer.db"))
        from io import BytesIO
        from PIL import Image

        class Display:
            def __init__(self):
                self.frames = 0
                with BytesIO() as out:
                    Image.new("RGB", (320,180), (16,200,80)).save(out, format="JPEG")
                    self.jpeg = out.getvalue()
            async def frame(self, *, edge, sharp):
                self.frames += 1
                if getattr(self, "denied", False):
                    raise RuntimeError("請允許螢幕錄製。")
                return self.jpeg
            async def stop(self): pass

        screen = Display()
        desktop.capabilities = {**desktop.capabilities, "keyboard": True, "paste": True, "copy": True}
        clip = {"revision": 0, "text": "", "selected": "", "menu": False}
        desktop.clipboard_revision = lambda: clip["revision"]
        desktop.clipboard_text = lambda: clip["text"]
        record = desktop.apply
        def apply(event):
            record(event)
            if event["kind"] == "copy" or (clip["menu"] and event["kind"] == "button" and event["button"] == 0 and event["down"]):
                clip.update(revision=clip["revision"] + 1, text=clip["selected"], menu=False)
        desktop.apply = apply
        probes = iter([False, True])
        desktop.editable_focus = lambda: next(probes, False)
        other = RecordingDesktop()
        async with TestServer(relay_app()) as relay, TestServer(create_app(secret, desktop, device_store=host_db, primary_capture=screen)) as sharing, \
                TestServer(create_app("viewer-only", other, device_store=viewer_db, primary_capture=Display())) as viewing, async_playwright() as pw:
            browser = await pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None,
                args=["--disable-background-timer-throttling", "--disable-renderer-backgrounding"])
            try:
                host = await browser.new_page()
                viewer = await browser.new_page(viewport={"width": 400, "height": 800}, is_mobile=True, has_touch=True)
                address = json.dumps(str(relay.make_url("/")).rstrip("/"))
                for page in (host, viewer):
                    await page.add_init_script("localStorage.setItem('rc-relay'," + address + ")")

                # Simulate a pair of networks where no direct media path is possible.
                await host.add_init_script("window.RTCPeerConnection = undefined")
                await viewer.add_init_script("window.RTCPeerConnection = undefined")
                await host.goto(str(sharing.make_url("/online.html")) + "#host=" + secret)
                await expect(host.locator("#invitation")).to_be_visible()
                invite = await host.locator("#invite").input_value()
                self.assertRegex(invite, r"^[0-9]{4}$")
                await viewer.goto(str(viewing.make_url("/online.html"))+"#host=viewer-only")
                await expect(viewer.locator("#self-name")).to_have_text(socket.gethostname()[:48])
                await expect(viewer.locator("#connected-count")).to_have_text("0")
                await expect(viewer.locator("#device-count")).to_have_text("0")
                await expect(viewer.locator("#remembered button")).to_have_count(0)
                await viewer.locator("nav [data-page=settings]").click()
                await viewer.locator("#name").fill("測試平板")
                await viewer.locator("nav [data-page=connect]").click()
                await viewer.locator("#code").fill(invite)
                # The fourth digit submits the pairing request.
                await expect(host.get_by_role("button", name="允許操作")).to_be_visible()
                await expect(viewer.locator("#stage")).to_be_hidden()
                await expect(host.locator("#connected-count")).to_have_text("0")
                await expect(host.locator("#remembered button")).to_have_count(0)
                self.assertEqual(screen.frames, 0)
                await host.get_by_role("button", name="允許操作").click()
                await viewer.wait_for_function("""() => {const c=document.querySelector('#picture');
                    return c.width===320 && c.getContext('2d').getImageData(160,90,1,1).data[1]>155}""")
                await expect(host.locator("#connected-count")).to_have_text("1")
                await expect(host.locator("#connected-list")).to_contain_text("測試平板")
                box = await viewer.locator("#picture").bounding_box()
                self.assertEqual((box["width"],box["height"]), (400,800))
                handle = viewer.locator("#viewer-tools-toggle")
                await handle.click()
                fullscreen = viewer.locator("#viewer-fullscreen")
                await fullscreen.click()
                await viewer.wait_for_function("() => document.fullscreenElement === document.documentElement")
                await expect(viewer.locator("#stage")).to_be_visible()
                await handle.click()
                await expect(fullscreen).to_have_text("離開全螢幕")
                await fullscreen.click()
                await viewer.wait_for_function("() => document.fullscreenElement === null")
                await expect(viewer.locator("#picture")).to_be_focused()
                await viewer.keyboard.press("a")
                async with asyncio.timeout(5):
                    while True:
                        key = await desktop.events.get()
                        if key["kind"] != "release":
                            break
                self.assertEqual((key["kind"],key["code"],key["down"]),("key","KeyA",True))
                await desktop.events.get()
                await viewer.touchscreen.tap(300,400)
                tap = await asyncio.wait_for(desktop.events.get(),5)
                self.assertEqual((tap["kind"], tap["down"]), ("button",True))
                self.assertAlmostEqual(tap["x"], 0.75, places=2)
                self.assertAlmostEqual(tap["y"], 0.5, places=2)
                await expect(viewer.locator("#ime")).to_be_focused()
                await viewer.keyboard.insert_text("你好")
                while True:
                    received = await asyncio.wait_for(desktop.events.get(),5)
                    if received["kind"] == "text": break
                self.assertEqual(received["text"],"你好")
                # Android IMEs may implement deletion with a cancelable beforeinput
                # or an uncancelable one followed by input. Each edits exactly once.
                editor = viewer.locator("#ime")
                await editor.evaluate("""field => {
                  const edit = (type, cancelable) => {
                    const apply = field.dispatchEvent(new InputEvent("beforeinput",
                      {bubbles:true, cancelable, inputType:type}));
                    if (apply) {
                      field.value = field.value.slice(1);
                      field.dispatchEvent(new InputEvent("input", {bubbles:true, inputType:type}));
                    }
                  };
                  for (const cancelable of [true, false]) {
                    edit("deleteContentBackward", cancelable);
                    edit("deleteContentForward", cancelable);
                  }
                  field.dispatchEvent(new CustomEvent("remote-delete", {detail:-3}));
                  field.dispatchEvent(new CustomEvent("remote-delete", {detail:2}));
                  field.dispatchEvent(new CompositionEvent("compositionstart"));
                  field.dispatchEvent(new CustomEvent("remote-delete", {detail:-1}));
                  edit("deleteContentBackward", true);
                  field.dispatchEvent(new CompositionEvent("compositionend"));
                }""")
                await viewer.keyboard.press("Tab")
                edits = []
                async with asyncio.timeout(5):
                    while True:
                        e = await desktop.events.get()
                        if e["kind"] == "key":
                            if e["code"] == "Tab" and not e["down"]: break
                            if e["code"] != "Tab": edits.append((e["code"], e["down"]))
                expected_keys = ["Backspace", "Delete"] * 2 + ["Backspace"] * 3 + ["Delete"] * 2
                self.assertEqual(edits, [(code, down) for code in expected_keys for down in (True, False)])
                await viewer.keyboard.press("Escape")
                handle = viewer.locator("#viewer-tools-toggle")
                await expect(handle).to_have_attribute("aria-expanded", "false")
                await expect(viewer.locator("#viewer-tools")).to_be_hidden()
                rect = await handle.bounding_box()
                pointer = await viewer.context.new_cdp_session(viewer)
                for kind, points in [
                    ("touchStart", [{"x": rect["x"] + 22, "y": rect["y"] + 22}]),
                    ("touchMove", [{"x": 16, "y": 795}]), ("touchEnd", []),
                ]:
                    await pointer.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})
                await pointer.detach()
                await expect(handle).to_have_attribute("aria-expanded", "false")
                moved = await handle.bounding_box()
                self.assertLess(moved["x"], 16)
                self.assertGreater(moved["y"], 740)
                await handle.tap()
                await expect(viewer.locator("#viewer-tools")).to_be_visible()
                tools = await viewer.locator("#viewer-tools").bounding_box()
                self.assertLessEqual(tools["y"] + tools["height"], moved["y"])
                await viewer.locator("#keyboard-button").click()
                await expect(viewer.locator("#ime")).to_be_focused()
                await viewer.keyboard.press("Escape")
                await viewer.context.grant_permissions(["clipboard-read", "clipboard-write"])
                copied = "第一行\n第二行\t📋"
                await viewer.evaluate("text => navigator.clipboard.writeText(text)", copied)
                await viewer.locator("#paste-button").click()
                while True:
                    pasted = await asyncio.wait_for(desktop.events.get(), 5)
                    if pasted["kind"] == "paste": break
                self.assertEqual(pasted["text"], copied)
                await expect(viewer.locator("#screenshot-status")).to_contain_text("已將文字送到電腦")
                # Exercise the Android shortcut path with the browser's actual system clipboard.
                await viewer.evaluate("window.ViewerScreen = {setActive() {}, keyboard() {}}")
                clip["selected"] = "電腦上選取的文字\n📋"
                await viewer.locator("#picture").focus()
                await viewer.keyboard.press("Control+c")
                await viewer.keyboard.press("Control+v")
                async with asyncio.timeout(5):
                    while (await desktop.events.get())["kind"] != "paste-remote": pass
                await viewer.wait_for_function("async text => await navigator.clipboard.readText() === text",
                                               arg=clip["selected"])
                await viewer.locator("#picture").click(button="right")
                clip.update(selected="遠端選單的複製", menu=True)
                await viewer.locator("#picture").click()
                await viewer.wait_for_function("async text => await navigator.clipboard.readText() === text",
                                               arg=clip["selected"])
                await viewer.evaluate("delete window.ViewerScreen")
                await handle.tap()
                await viewer.locator("#video-menu summary").click()
                await viewer.locator("#quality").select_option("1280")
                await viewer.locator("#fps").select_option("60")
                await viewer.locator("#video-menu summary").click()
                await viewer.locator("#picture").evaluate("""c=>{
                    const r=c.getBoundingClientRect();
                    c.dispatchEvent(new WheelEvent('wheel',{cancelable:true,clientX:r.left+r.width/2,
                      clientY:r.top+r.height/2,deltaY:1.25,deltaX:-0.5}));}""")
                event = await asyncio.wait_for(desktop.wheel.get(), timeout=5)
                self.assertEqual((event["dx"],event["dy"]),(-0.625,1.5625))  # 1.25x auto
                await host.locator("#stop").click()
                await expect(viewer.locator("#stage")).to_be_hidden()
                await asyncio.wait_for(desktop.released.wait(),timeout=5)
                await expect(host.locator("#connected-count")).to_have_text("0")
                await expect(viewer.locator("#connected-count")).to_have_text("0")
                await expect(viewer.locator("#device-count")).to_have_text("1")
                # Reproduce a capture permission failure after a pair has already been saved.
                await host.locator("#start").click()
                await expect(host.locator("#invitation")).to_be_visible()
                screen.denied = True
                await viewer.locator("nav [data-page=devices]").click()
                await viewer.locator("#remembered button").first.click()
                await viewer.locator("#action-connect").click()
                await expect(host.locator("#message")).to_contain_text("螢幕錄製")
                await expect(viewer.locator("#message")).to_contain_text("擷取")
                await expect(viewer.locator("#stage")).to_be_hidden()
                await expect(host.locator("#invitation")).to_be_visible()
                await expect(host.locator("#connected-count")).to_have_text("0")
                screen.denied = False
                # Reopening the Mac while the old host still holds the saved room can reject
                # its first registration. Keep the PIN listener and recover the saved route.
                await host.add_init_script("""{
                  const Original = WebSocket;
                  window.WebSocket = class extends Original {
                    send(data) {
                      if (!window.interrupted && this.url.endsWith('/v1/session') && typeof data === 'string') {
                        const m = JSON.parse(data);
                        if (m.role === 'host' && m.nonce) {
                          window.interrupted = true;
                          return this.close();
                        }
                      }
                      return super.send(data);
                    }
                  };
                }""")
                # Start a fresh session after reloading both dashboards and reconnect by name.
                await host.goto("about:blank")
                await host.goto(str(sharing.make_url("/online.html")) + "#host=" + secret)
                await viewer.goto("about:blank")
                await viewer.goto(str(viewing.make_url("/online.html"))+"#host=viewer-only")
                await expect(host.locator("#invitation")).to_be_visible()
                await expect(viewer.locator("#code")).to_have_value("")
                await viewer.locator("#remembered button").first.click()
                await viewer.locator("#action-connect").click()
                await expect(host.get_by_role("button",name="中斷連線")).to_be_visible(timeout=20000)
                await expect(host.get_by_role("button",name="允許操作")).to_have_count(0)
                await expect(host.locator("#status")).to_contain_text("遠端操作中")
                await expect(host.locator("#remembered .presence")).to_have_text("已連線")
                await expect(viewer.locator("#stage")).to_be_visible()
                # Retyping today's PIN must recover the original grant, even after a
                # restart. Temporarily unavailable macOS input must not prompt again.
                await expect(handle).to_have_attribute("aria-expanded", "false")
                self.assertEqual(await handle.bounding_box(), moved)
                await handle.click()
                await viewer.locator("#leave").click()
                await expect(host.locator("#connected-count")).to_have_text("0")
                desktop.capabilities = {**desktop.capabilities, "control": False, "controlHint": "請開啟輔助使用"}
                await viewer.locator("#add").click()
                await viewer.locator("#code").fill(await host.locator("#invite").input_value())
                await expect(host.get_by_text("請開啟輔助使用", exact=True)).to_be_visible()
                await expect(host.get_by_role("button",name="允許觀看")).to_have_count(0)
                await expect(host.get_by_role("button",name="允許操作")).to_have_count(0)
                desktop.capabilities["control"] = True
                await expect(viewer.locator("#stage")).to_be_visible(timeout=10000)
                await expect(viewer.locator("#view-mode")).to_be_hidden()
                await expect(host.locator("#device-count")).to_have_text("1")
                await expect(viewer.locator("#device-count")).to_have_text("1")
                await host.locator("#stop").click()
                await expect(viewer.locator("#stage")).to_be_hidden()
                # The same pairing also works in reverse without entering a new PIN.
                await viewer.goto("about:blank")
                await viewer.goto(str(viewing.make_url("/online.html")) + "#host=viewer-only")
                await viewer.locator("#self").click()
                await expect(viewer.locator("#invitation")).to_be_visible()
                await host.locator("#remembered button").first.click()
                await host.locator("#action-connect").click()
                await viewer.get_by_role("button",name="允許觀看").click()
                await expect(host.locator("#stage")).to_be_visible()
                await expect(host.locator("#view-mode")).to_be_visible()
                await host.locator("#viewer-tools-toggle").click()
                await host.locator("#leave").click()
                await expect(viewer.locator("#connected-count")).to_have_text("0")
                other.capabilities = {**other.capabilities, "control": False, "controlHint": "請允許輔助使用"}
                await host.locator("#action-connect").click()
                await expect(viewer.get_by_text("請允許輔助使用", exact=True)).to_be_visible()
                await expect(viewer.get_by_role("button",name="允許操作")).to_have_count(0)
                await expect(host.locator("#stage")).to_be_hidden()
                other.capabilities["control"] = True
                await viewer.get_by_role("button",name="重新檢查操作權限").click()
                await viewer.get_by_role("button",name="允許操作").click()
                await expect(host.locator("#stage")).to_be_visible()
                await expect(host.locator("#view-mode")).to_be_hidden()
                await host.wait_for_function("() => document.querySelector('#picture').getContext('2d').getImageData(160,90,1,1).data[1] > 155")
                await host.keyboard.press("b")
                key = await asyncio.wait_for(other.events.get(), 5)
                self.assertEqual((key["kind"],key["code"]), ("key","KeyB"))

            finally:
                await browser.close()

    async def test_embedded_login_renders_private_wss_console_and_does_not_save_secrets(self):
        from browser_phone_screen import Screen
        from base64 import b64encode
        from hashlib import sha256
        from cryptography import x509
        from cryptography.hazmat.primitives import serialization
        from server.pairings import update
        from relay.__main__ import create_app as relay_app
        import ipaddress
        import ssl
        import struct
        from aiohttp import web
        from scripts.start_lan import certificate_for

        # Single-colour RFB test fixture. No OS service or real credentials.
        key_seen = asyncio.Event()
        disconnected = asyncio.Event()

        async def console(request):
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            await ws.send_bytes(b"RFB 003.008\n")
            self.assertEqual(await ws.receive_bytes(), b"RFB 003.008\n")
            challenge = request.path == "/websockify"
            await ws.send_bytes(b"\x01\x02" if challenge else b"\x01\x01")
            self.assertEqual(await ws.receive_bytes(), b"\x02" if challenge else b"\x01")
            if challenge:
                await ws.send_bytes(secrets.token_bytes(16))
                self.assertEqual(len(await ws.receive_bytes()), 16)
            await ws.send_bytes(bytes(4))
            await ws.receive_bytes()  # ClientInit
            pix = struct.pack(">BBBBHHHBBBxxx", 32, 24, 0, 1, 255, 255, 255, 16, 8, 0)
            await ws.send_bytes(struct.pack(">HH", 80, 60) + pix + b"\0\0\0\x02PC")
            if challenge:
                await ws.send_bytes(struct.pack(">BBHHHHHi", 0, 0, 1, 0, 0, 80, 60, 0) + bytes([12, 192, 24, 0])*4800)
            async for msg in ws:
                if msg.type == web.WSMsgType.BINARY and b"\x04\x01\0\0\0\0\0z" in msg.data:
                    key_seen.set()
            disconnected.set()
            return ws

        async with AsyncExitStack() as stack:
            root = Path(stack.enter_context(TemporaryDirectory()))
            relay = await stack.enter_async_context(TestServer(relay_app()))
            address = str(relay.make_url("/")).rstrip("/")
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            cert = certificate_for(ipaddress.ip_address("127.0.0.1"), root / "test-ca")
            tls.load_cert_chain(cert / "server.crt", cert / "server.key")
            app = web.Application()
            app.router.add_get("/websockify", console)
            app.router.add_get("/noauth", console)
            gateway = TestServer(app)
            await gateway.start_server(ssl=tls)
            stack.push_async_callback(gateway.close)
            endpoint = f"wss://127.0.0.1:{gateway.port}/websockify"
            # Trust only this test server's temporary key, in this Chromium instance.
            pub = x509.load_pem_x509_certificate((cert / "server.crt").read_bytes()).public_key()
            spki = pub.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
            pin = b64encode(sha256(spki).digest()).decode()
            pw = await stack.enter_async_context(async_playwright())
            browser = await pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None,
                                               args=["--ignore-certificate-errors-spki-list=" + pin])
            stack.push_async_callback(browser.close)
            pair = dict(listen=secrets.token_urlsafe(24), dial=secrets.token_urlsafe(24),
                        name="Lab PC", platform="Windows", address=address, grant="")
            update(root / "tablet", "save", pair)
            local = await stack.enter_async_context(TestServer(create_app("tablet", RecordingDesktop(),
                device_store=root / "tablet", primary_capture=Screen(b""))))
            page = await browser.new_page(viewport={"width": 390, "height": 760})
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            await page.add_init_script(f"localStorage.setItem('rc-relay', {json.dumps(address)});")
            await page.goto(str(local.make_url("/online.html")) + "#host=tablet")
            await page.locator("#remembered button").first.click()
            await page.locator("#advanced-login summary").click()
            await page.locator("#private-login").click()
            await page.locator("#login-url").fill(endpoint.replace("/websockify", "/noauth"))
            await page.locator("#login-config button").first.click()
            await expect(page.locator("#login-status")).to_contain_text("未要求 VNC 密碼")
            await expect(page.locator("#login-screen")).to_be_hidden()
            await asyncio.wait_for(disconnected.wait(), 3)
            disconnected.clear()
            await page.locator("#login-url").fill(endpoint)
            await page.locator("#login-config button").first.click()
            await expect(page.locator("#login-secret")).to_be_visible()
            await page.locator("#login-secret").fill("fixture")
            await page.locator("#login-auth button[type=submit]").click()
            await expect(page.locator("#login-screen canvas")).to_be_visible()
            await page.wait_for_function("""() => document.querySelector('#login-screen canvas')
                .getContext('2d').getImageData(1,1,1,1).data[1] === 192""", timeout=5000)
            self.assertEqual(await page.locator("#login-secret").input_value(), "")
            await page.locator("#login-keys").click()
            await page.keyboard.type("z")
            await asyncio.wait_for(key_seen.wait(), 3)
            self.assertEqual(await page.locator("#login-ime").input_value(), "")
            self.assertEqual(update(root / "tablet", "list", {}), [{**pair, "console": endpoint}])
            await page.locator("#login-exit").click()
            await asyncio.wait_for(disconnected.wait(), 3)
            await expect(page.locator("#login-console")).to_be_hidden()
            await expect(page.locator("#login-screen canvas")).to_have_count(0)
            self.assertEqual(len(page.context.pages), 1)
            self.assertEqual(errors, [])

    async def test_bidirectional_clipboard_p2p_control_and_scroll_speed(self):
        from relay.__main__ import create_app as relay_app
        from server.pairings import update
        from io import BytesIO
        from PIL import Image

        class ColorScreen:
            locked = True

            def session_locked(self, *, refresh=False):
                return self.locked

            def __init__(self):
                with BytesIO() as out:
                    Image.new("RGB", (640, 360), (24, 196, 92)).save(out, format="JPEG")
                    self.jpeg = out.getvalue()

            async def frame(self, *, edge, sharp):
                return self.jpeg

            async def stop(self):
                pass

        ice = ice_configuration(os.environ.get("REMOTE_ICE_SERVERS", "[]"))
        host_desktop, ctrl_desktop = RecordingDesktop(), RecordingDesktop()
        host_clip = {"rev": 1, "text": "初始未同步"}
        ctrl_clip = {"rev": 1, "text": "控制端原有文字"}
        for desk, state in ((host_desktop, host_clip), (ctrl_desktop, ctrl_clip)):
            desk.capabilities = {**desk.capabilities, "copy": True, "paste": True, "keyboard": False}
            desk.clipboard_revision = (lambda s: lambda: s["rev"])(state)
            desk.clipboard_text = (lambda s: lambda: s["text"])(state)

            def make_copy(s):
                def _copy(value):
                    s["rev"] += 1
                    s["text"] = value
                return _copy

            desk.copy_text = make_copy(state)
            orig_apply = desk.apply

            def make_apply(s, orig):
                def _apply(event):
                    orig(event)
                    if event["kind"] in ("clipboard-set", "paste"):
                        s["rev"] += 1
                        s["text"] = event["text"]
                return _apply

            desk.apply = make_apply(state, orig_apply)

        with TemporaryDirectory() as tmp:
            host_db, ctrl_db = Path(tmp) / "host.db", Path(tmp) / "ctrl.db"
            async with TestServer(relay_app()) as relay, \
                    TestServer(create_app("host-sec", host_desktop, ice, device_store=host_db, primary_capture=ColorScreen())) as host_srv, \
                    TestServer(create_app("ctrl-sec", ctrl_desktop, ice, device_store=ctrl_db, primary_capture=ColorScreen())) as ctrl_srv, \
                    async_playwright() as pw:
                address = str(relay.make_url("/")).rstrip("/")
                a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
                update(host_db, "save", dict(listen=a, dial=b, name="Controller", platform="Windows", address=address, grant="control"))
                update(ctrl_db, "save", dict(listen=b, dial=a, name="HostPC", platform="Windows", address=address, grant=""))
                update(ctrl_db, "console", dict(listen=b, dial=a, address=address,
                                                 console="wss://127.0.0.1:1/websockify"))
                browser = await pw.chromium.launch(
                    executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None,
                    args=["--disable-background-timer-throttling", "--disable-renderer-backgrounding",
                          "--allow-loopback-in-peer-connection"],
                )
                try:
                    host = await browser.new_page()
                    ctrl = await browser.new_page(viewport={"width": 640, "height": 480})
                    for p in (host, ctrl):
                        await p.add_init_script(f"localStorage.setItem('rc-relay', {json.dumps(address)});")
                    async def windows_identity(route):
                        if route.request.post_data_json.get("action") == "self":
                            await route.fulfill(json={"name": "HostPC", "platform": "Windows"})
                        else:
                            await route.continue_()
                    await host.route("**/api/paired", windows_identity)
                    await host.goto(str(host_srv.make_url("/online.html")) + "#host=host-sec")
                    await expect(host.locator("#invitation")).to_be_visible()
                    await ctrl.goto(str(ctrl_srv.make_url("/online.html")) + "#host=ctrl-sec")
                    await ctrl.locator("#remembered button").first.click()
                    await ctrl.locator("#action-connect").click()
                    await expect(ctrl.locator("#stage")).to_be_visible(timeout=15000)
                    # A previously approved controller may arrive while the host is already locked.
                    await expect(ctrl.locator("#first-picture")).to_contain_text("Windows 已鎖定")
                    await expect(ctrl.locator("#first-picture button")).to_be_visible()
                    await expect(ctrl.locator("#direct-video")).to_be_hidden()
                    ColorScreen.locked = False
                    await expect(ctrl.locator("#first-picture")).to_be_hidden(timeout=15000)
                    # Direct WebRTC P2P video + P2P control DataChannel connect over loopback.
                    await expect(ctrl.locator("#stats")).to_contain_text("直連 WebRTC", timeout=15000)
                    await expect(ctrl.locator("#stats")).to_contain_text("P2P 控制", timeout=15000)
                    await expect(ctrl.locator("#direct-video")).to_be_visible()

                    # Merely regaining focus must not export pre-connection text.
                    await ctrl.evaluate("window.dispatchEvent(new Event('focus'))")
                    await asyncio.sleep(0.35)
                    self.assertEqual(host_clip["rev"], 1)
                    self.assertEqual(ctrl_clip["rev"], 1)
                    # 1. Controller -> Host automatic clipboard sync (copy locally on controller).
                    ctrl_clip["rev"] += 1
                    ctrl_clip["text"] = "控制端自動同步文字"
                    async with asyncio.timeout(5):
                        while host_clip["text"] != "控制端自動同步文字":
                            await asyncio.sleep(0.05)

                    # 2. Desktop Ctrl+V pastes controller's fresh local clipboard text (not stale paste-remote).
                    ctrl_clip["rev"] += 1
                    ctrl_clip["text"] = "控制端 Ctrl+V 貼上測試"
                    await ctrl.locator("#picture").focus()
                    await ctrl.keyboard.press("Control+v")
                    async with asyncio.timeout(5):
                        while True:
                            ev = await host_desktop.events.get()
                            if ev["kind"] == "paste":
                                self.assertEqual(ev["text"], "控制端 Ctrl+V 貼上測試")
                                break

                    # 3. Host -> Controller automatic clipboard sync (independent host copy, no Ctrl+C!).
                    host_clip["rev"] += 1
                    host_clip["text"] = "被控端獨立複製文字"
                    async with asyncio.timeout(5):
                        while ctrl_clip["text"] != "被控端獨立複製文字":
                            await asyncio.sleep(0.05)
                    # Verify no echo back to host.
                    rev_after = host_clip["rev"]
                    await asyncio.sleep(0.6)
                    self.assertEqual(host_clip["rev"], rev_after)

                    # 4. Scroll speed setting multiplies wheel delta cleanly.
                    await ctrl.locator("#scroll-speed").evaluate("el => { el.value = '2'; el.dispatchEvent(new Event('change')); }")
                    while not host_desktop.wheel.empty():
                        host_desktop.wheel.get_nowait()
                    await ctrl.locator("#picture").evaluate("""c => {
                        const r = c.getBoundingClientRect();
                        c.dispatchEvent(new WheelEvent('wheel', {
                            cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
                            deltaX: 0, deltaY: 30
                        }));
                    }""")
                    wheel = await asyncio.wait_for(host_desktop.wheel.get(), timeout=5)
                    self.assertAlmostEqual(wheel["dy"], 60.0, delta=0.1)

                    # Suspended media cannot leak the last frame or a clipboard update.
                    ColorScreen.locked = True
                    await expect(ctrl.locator("#first-picture")).to_contain_text("Windows 已鎖定")
                    await expect(ctrl.locator("#direct-video")).to_be_hidden()
                    self.assertEqual(await ctrl.locator("#picture").evaluate(
                        "c => c.getContext('2d').getImageData(20,20,1,1).data[1]"), 0)
                    host_clip.update(rev=host_clip["rev"] + 1, text="鎖定期間")
                    await asyncio.sleep(0.6)
                    await ctrl.evaluate("""() => {
                        window.ViewerScreen = {setClipboardSync(id){window.testClipboardId = id},
                            setActive(){}, keyboard(){}};
                    }""")
                    ColorScreen.locked = False
                    await expect(ctrl.locator("#first-picture")).to_be_hidden(timeout=10000)
                    await expect(ctrl.locator("#stats")).to_contain_text("P2P 控制", timeout=15000)
                    self.assertEqual(ctrl_clip["text"], "被控端獨立複製文字")
                    await ctrl.evaluate("""() => {
                        window.remoteLocalClipboard(window.testClipboardId - 1, '前次連線');
                        window.remoteLocalClipboard(window.testClipboardId, '解鎖後');
                    }""")
                    async with asyncio.timeout(5):
                        while host_clip["text"] != "解鎖後":
                            await asyncio.sleep(0.05)
                    self.assertEqual(host_clip["rev"], rev_after + 2)
                    # Explicitly opening the OS login provider must suspend this
                    # paired controller until the user returns, even on unlock.
                    ColorScreen.locked = True
                    await ctrl.locator("#first-picture button").click()
                    await expect(ctrl.locator("#login-console")).to_be_visible()
                    ColorScreen.locked = False
                    await expect(host.locator("#connected-count")).to_have_text("0")
                    await ctrl.locator("#login-return").click()
                    await expect(ctrl.locator("#stage")).to_be_visible(timeout=15000)
                    await expect(ctrl.locator("#first-picture")).to_be_hidden(timeout=15000)
                    await expect(host.locator("#connected-count")).to_have_text("1")
                finally:
                    await browser.close()


class PhoneDirectorySmoke(unittest.IsolatedAsyncioTestCase):
    async def test_saved_device_presence_updates_without_opening_a_control_session(self):
        from aiohttp import ClientSession
        from relay.__main__ import create_app as relay_app
        from base64 import urlsafe_b64decode
        from hashlib import sha256
        async with AsyncExitStack() as stack:
            relay = await stack.enter_async_context(TestServer(relay_app()))
            site = await stack.enter_async_context(TestServer(create_app("host", RecordingDesktop())))
            client = await stack.enter_async_context(ClientSession())
            address = str(relay.make_url("/")).rstrip("/")
            pairs = [
                dict(name=name, platform=platform, address=url, listen=secrets.token_urlsafe(24),
                     dial=secrets.token_urlsafe(24), grant="")
                for name, platform, url in (
                    ("Lab Windows", "Windows", address), ("Lab Ubuntu", "Linux", address),
                    ("Lab Mac", "Darwin", str(site.make_url("/")).rstrip("/")),
                )
            ]
            # Reply as an older PC would. The viewer must disconnect without requesting control.
            room = sha256(urlsafe_b64decode(pairs[0]["dial"])).hexdigest()[:32]
            host = await client.ws_connect(relay.make_url("/v1/session"))
            await host.send_json({"role": "host", "room": room})
            self.assertEqual((await host.receive_json())["t"], "ready")
            pw = await stack.enter_async_context(async_playwright())
            browser = await pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None)
            stack.push_async_callback(browser.close)
            page = await browser.new_page(viewport={"width": 360, "height": 810}, is_mobile=True)
            await page.add_init_script("""window.PhoneDevices = {
              name: () => 'SM-X930', update: () => JSON.stringify(%s)
            };""" % json.dumps(pairs))
            await page.goto(str(site.make_url("/online.html")))
            request = await host.receive_json(timeout=8)
            self.assertEqual(request["t"], "join")
            await host.send_json({"t": "hello", "id": request["id"], "nonce": secrets.token_hex(16)})
            self.assertEqual((await host.receive_json(timeout=8))["t"], "left")
            labels = page.locator("#remembered .presence")
            await expect(labels).to_have_text(["在線", "離線", "無法確認"])
            await expect(page.locator("#connected-count")).to_have_text("0")
            await expect(page.locator("#online-count")).to_have_text("1 台在線")
            await expect(page.locator("#joining")).to_be_hidden()
            self.assertTrue(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            await page.locator("#remembered button").first.click()
            await expect(page.locator("#detail-presence")).to_have_text("在線")
            await page.locator("#back-list").click()
            await page.locator("#search").fill("Windows")
            await host.close()
            await page.locator("#refresh-presence").click()
            await expect(labels).to_have_text(["離線"])
            await page.locator("#search").fill("")
            await expect(labels).to_have_text(["離線", "離線", "無法確認"])
            await page.context.set_offline(True)
            await expect(labels).to_have_text(["無法確認", "無法確認", "無法確認"])
            await page.context.set_offline(False)
            await expect(labels).to_have_text(["離線", "離線", "無法確認"])
            await expect(page.locator("#connected-count")).to_have_text("0")

    async def test_two_legacy_records_do_not_make_two_connected_computers(self):
        async with TestServer(create_app("host", RecordingDesktop())) as site, async_playwright() as pw:
            browser = await pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None)
            try:
                page = await browser.new_page(viewport={"width": 393, "height": 852}, is_mobile=True)
                await page.add_init_script("""window.PhoneDevices = {
                    name: () => 'SM-S9280',
                    sessionState: () => JSON.stringify({peers: [], lan: -1, listening: false}),
                    update: () => JSON.stringify(['A','B'].map(id => ({
                      listen:id.repeat(32), dial:id.toLowerCase().repeat(32), address:'https://relay.example',
                      name:'我的電腦', grant:''}))) };""")
                await page.goto(str(site.make_url("/online.html")))
                await expect(page.locator("#self-name")).to_have_text("SM-S9280")
                await expect(page.locator("#connected-count")).to_have_text("0")
                await expect(page.locator("#status")).to_have_text("未連線")
                await expect(page.locator("#device-count")).to_have_text("2")
                await expect(page.locator("#remembered button")).to_have_count(0)
                await expect(page.get_by_text("我的電腦", exact=True)).to_have_count(0)
                await expect(page.locator("#legacy-list")).to_be_hidden()
                await page.locator("#legacy summary").click()
                await expect(page.locator("#legacy-list button")).to_have_count(2)
                await page.locator("#legacy-list button").first.click()
                await expect(page.locator("#device-title")).to_have_text("未命名的配對紀錄 1")
                await page.evaluate("""() => {PhoneDevices.sessionState = () => JSON.stringify({
                    peers: [{name:'書房電腦', control:true}], lan:-1, listening:true}); refreshDashboard();}""")
                await expect(page.locator("#connected-count")).to_have_text("1")
                await expect(page.locator("#connected-list")).to_contain_text("書房電腦")
            finally:
                await browser.close()


class UpdateScreenSmoke(unittest.IsolatedAsyncioTestCase):
    async def test_launch_checks_then_user_starts_install_from_desktop(self):
        class Updater:
            def __init__(self):
                self.calls = []
            async def run(self, action, busy):
                self.calls.append(action)
                if action == "install":
                    return {"installing": True}
                return {"current":"0.4.0", "latest":"0.5.0", "available":True}
        updater = Updater()
        async with TestServer(create_app("test-console", RecordingDesktop(), updater=updater)) as server, async_playwright() as pw:
            browser = await pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None)
            try:
                page = await browser.new_page()
                await page.goto(str(server.make_url("/online.html")) + "#host=test-console")
                await page.locator("nav [data-page=settings]").click()
                await expect(page.locator("#update-status")).to_contain_text("0.5.0")
                await page.get_by_role("button", name="檢查更新").click()
                await expect(page.locator("#update-status")).to_contain_text("0.5.0")
                await page.get_by_role("button",name="立即更新").click()
                await expect(page.locator("#update-status")).to_contain_text("已開啟安裝程式")
                self.assertEqual(updater.calls,["check","check","install"])
                response = await page.request.post(str(server.make_url("/api/update")),data={"action":"install"})
                self.assertEqual(response.status,403)
            finally:
                await browser.close()
