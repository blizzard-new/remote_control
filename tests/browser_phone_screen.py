import asyncio
from base64 import b64decode
import json
import os
import re
import secrets
import unittest
from contextlib import AsyncExitStack
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestServer
from PIL import Image, ImageDraw, ImageChops, ImageStat

from native.screen import PrimaryScreen
from native.monitors import Monitor
from playwright.async_api import async_playwright, expect

from browser_smoke import RecordingDesktop
from relay.__main__ import create_app as relay_app
from server.app import create_app
from server.pairings import update


class Screen:
    def __init__(self, jpeg):
        self.jpeg = jpeg

    async def frame(self, *, edge, sharp):
        return self.jpeg

    async def stop(self):
        pass


def jpeg(image):
    stream = BytesIO()
    image.save(stream, "JPEG")
    return stream.getvalue()


def phone_frame():
    fixture = os.environ.get("REMOTE_ANDROID_FRAME")
    if fixture:
        return Path(fixture).read_bytes()
    image = Image.new("RGB", (320, 640), (26, 200, 130))
    ImageDraw.Draw(image).rectangle((160, 0, 320, 640), fill=(204, 48, 64))
    return jpeg(image)


async def launch_browser(stack):
    playwright = await stack.enter_async_context(async_playwright())
    engine = os.environ.get("REMOTE_BROWSER", "chromium")
    options = {"executable_path": os.environ.get("CHROMIUM_EXECUTABLE")} if engine == "chromium" else {}
    browser = await getattr(playwright, engine).launch(**options)
    stack.push_async_callback(browser.close)
    return browser


async def open_device(browser, server, address, name, platform, token):
    page = await browser.new_page()

    async def identify(route):
        if route.request.post_data_json.get("action") == "self":
            await route.fulfill(json={"name": name, "platform": platform})
        else:
            await route.continue_()

    await page.route("**/api/paired", identify)
    await page.add_init_script(
        f"localStorage.setItem('rc-relay', {json.dumps(address)});"
        "window.RTCPeerConnection = undefined;"
    )
    if platform == "Darwin":
        await page.add_init_script("window.createImageBitmap = undefined;")
    await page.goto(str(server.make_url("/online.html")) + "#host=" + token)
    await expect(page.locator("#invitation")).to_be_visible()
    return page


async def visible_phone(page):
    await expect(page.locator("#stage")).to_be_visible()
    await page.wait_for_function("""() => {
      const canvas = document.querySelector('#picture'), ctx = canvas.getContext('2d');
      const left = ctx.getImageData(canvas.width/4, canvas.height/2, 1, 1).data;
      const right = ctx.getImageData(3*canvas.width/4, canvas.height/2, 1, 1).data;
      return left[1] > 160 && left[0] < 65 && right[0] > 160 && right[1] < 85;
    }""", timeout=15000)
    await expect(page.locator("#first-picture")).to_be_hidden()


class PhoneScreenSmoke(unittest.IsolatedAsyncioTestCase):
    async def test_locked_pc_direct_with_authorized_tablet(self):
        from contextlib import asynccontextmanager
        from native import lock_screen

        class PC(Screen):
            locked = True

            def session_locked(self, *, refresh=False):
                return self.locked

        service = Mock(width=800, height=480)
        image = Image.new("RGB", (800, 480), (27, 86, 177))

        @asynccontextmanager
        async def display(password):
            self.assertEqual(password, "test-key")
            yield service

        async def frames(client):
            yield lock_screen.jpeg(image)
            await asyncio.Event().wait()

        async with AsyncExitStack() as stack:
            root = Path(stack.enter_context(TemporaryDirectory()))
            relay = await stack.enter_async_context(TestServer(relay_app()))
            address = str(relay.make_url("/")).rstrip("/")
            browser = await launch_browser(stack)
            a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
            update(root / "host", "save", dict(listen=a, dial=b, address=address, name="Tablet",
                                                  grant="control", platform="Android"))
            update(root / "tablet", "save", dict(listen=b, dial=a, address=address, name="Lab PC",
                                                    grant="", platform="Windows"))
            pc = PC(jpeg(Image.new("RGB", (320, 160), "green")))
            desktop = RecordingDesktop()
            stack.enter_context(patch.object(lock_screen, "credential", return_value="test-key"))
            stack.enter_context(patch.object(lock_screen, "is_locked_console", lambda: pc.locked))
            stack.enter_context(patch.object(lock_screen, "display", display))
            stack.enter_context(patch.object(lock_screen, "frames", frames))
            with patch("server.app.platform.system", return_value="Windows"):
                app = create_app("owner", desktop, device_store=root / "host", primary_capture=pc)
            server = await stack.enter_async_context(TestServer(app))
            tablet_server = await stack.enter_async_context(TestServer(create_app("viewer", RecordingDesktop(),
                device_store=root / "tablet", primary_capture=Screen(b""))))
            host = await open_device(browser, server, address, "Lab PC", "Windows", "owner")
            tablet = await open_device(browser, tablet_server, address, "Tablet", "Android", "viewer")
            await tablet.set_viewport_size({"width": 1280, "height": 760})
            await tablet.locator("#remembered button").first.click()
            await tablet.locator("#action-boot").click()
            await expect(tablet.locator("#locked-desktop")).to_be_visible(timeout=10000)
            await expect(tablet.locator("#login-console")).to_be_hidden()
            await expect(tablet.locator("#locked-desktop input")).to_have_count(0)
            self.assertGreater(await tablet.locator("#lock-image").evaluate(
                "c=>c.getContext('2d').getImageData(10,10,1,1).data[2]"), 170)
            await tablet.locator("#lock-image").click()
            await asyncio.sleep(.1)
            await tablet.locator('#lock-pad [data-key="5"]').click()
            await asyncio.sleep(.1)
            await tablet.keyboard.press("Backspace")
            await asyncio.sleep(.1)
            await tablet.keyboard.press("Enter")
            async with asyncio.timeout(4):
                while service.keyEvent.call_count < 6:
                    await asyncio.sleep(.05)
            x, y, button = service.pointerEvent.call_args.args
            self.assertAlmostEqual(x, 400, delta=2)
            self.assertAlmostEqual(y, 240, delta=2)
            self.assertEqual(button, 0)
            self.assertEqual([c.args for c in service.keyEvent.call_args_list],
                             [(n, d) for n in (53, 0xff08, 0xff0d) for d in (True, False)])
            self.assertTrue(desktop.events.empty())
            await tablet.set_viewport_size({"width": 390, "height": 740})
            await expect(tablet.locator("#lock-exit")).to_be_in_viewport()
            pc.locked = False
            await expect(tablet.locator("#locked-desktop")).to_be_hidden()
            await expect(tablet.locator("#first-picture")).to_be_hidden()
            await expect(host.locator("#connected-count")).to_have_text("1")
            pc.locked = True
            await expect(tablet.locator("#locked-desktop")).to_be_visible()
            await tablet.evaluate("""() => {
                Object.defineProperty(document, "hidden", {configurable:true, value:true});
                document.dispatchEvent(new Event("visibilitychange"));
                delete document.hidden;
            }""")
            await expect(tablet.locator("#locked-desktop")).to_be_hidden()
            self.assertEqual(await tablet.locator("#lock-image").evaluate("c => c.width"), 1)
            await expect(host.locator("#connected-count")).to_have_text("0")
            await tablet.locator("#action-view").click()
            await expect(tablet.locator("#first-picture")).to_contain_text("Windows 已鎖定")
            await expect(tablet.locator("#locked-desktop")).to_be_hidden()

    async def test_boot_login_wait_cancel_expiry_and_return_to_same_desktop(self):
        async with AsyncExitStack() as stack:
            root = Path(stack.enter_context(TemporaryDirectory()))
            relay = await stack.enter_async_context(TestServer(relay_app()))
            address = str(relay.make_url("/")).rstrip("/")
            browser = await launch_browser(stack)
            a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
            update(root / "host", "save", dict(listen=a, dial=b, name="Tablet", address=address, grant="control"))
            pair = dict(listen=b, dial=a, name="Lab PC", platform="Windows", address=address, grant="")
            update(root / "tablet", "save", pair)
            local = await stack.enter_async_context(TestServer(create_app("tablet", RecordingDesktop(),
                device_store=root / "tablet", primary_capture=Screen(b""))))
            viewer = await browser.new_page(viewport={"width": 412, "height": 780})
            await viewer.add_init_script(f"localStorage.setItem('rc-relay', {json.dumps(address)});")
            await viewer.add_init_script("""
                window.RTCPeerConnection = undefined;
                const now = Date.now;
                window.advance = 0;
                Date.now = () => now() + window.advance;
                window.ViewerScreen = {keyboard() {}, setActive() {}};
            """)
            await viewer.goto(str(local.make_url("/online.html")) + "#host=tablet")
            await viewer.locator("#remembered button").first.click()
            await expect(viewer.locator("#detail-presence")).to_have_text("離線")
            await viewer.locator("#advanced-login summary").click()
            await viewer.locator("#private-login").click()
            await expect(viewer.locator("#login-console")).to_be_visible()
            await viewer.locator("#login-url").fill("ws://host.local/untrusted")
            await viewer.locator("#login-config button").first.click()
            await expect(viewer.locator("#login-status")).to_contain_text("wss://")
            await viewer.locator("#login-exit").click()
            await expect(viewer.locator("#joining")).to_be_hidden()
            await viewer.locator("#action-connect").click()
            await expect(viewer.locator("#joining-note")).to_contain_text("主機尚未上線")
            await viewer.evaluate("window.advance = 301000; window.dispatchEvent(new Event('focus'))")
            await expect(viewer.locator("#joining")).to_be_hidden()
            await expect(viewer.locator("#message")).to_contain_text("已等候 5 分鐘")
            await viewer.evaluate("window.advance = 0")
            await viewer.locator("#action-connect").click()
            await expect(viewer.locator("#joining-note")).to_contain_text("主機尚未上線")
            await expect(viewer.locator("#boot-login")).to_be_hidden()
            await expect(viewer.locator("#login-console")).to_be_hidden()
            await viewer.locator("#cancel").click()
            await viewer.locator("#private-login").click()
            await expect(viewer.locator("#login-url")).to_be_visible()
            screen = Screen(jpeg(Image.new("RGB", (320, 160), "green")))
            server = await stack.enter_async_context(TestServer(create_app("host", RecordingDesktop(),
                device_store=root / "host", primary_capture=screen)))
            host = await open_device(browser, server, address, "Lab PC", "Windows", "host")
            await expect(host.locator("#connected-count")).to_have_text("0")
            # A pairing removed in a second dashboard must not be used after returning.
            update(root / "tablet", "forget", pair)
            await viewer.locator("#login-return").click()
            await expect(viewer.locator("#message")).to_contain_text("配對紀錄已變更")
            await expect(host.locator("#connected-count")).to_have_text("0")
            await host.close()
            update(root / "tablet", "save", pair)
            await viewer.reload()
            await viewer.locator("#remembered button").first.click()
            await viewer.locator("#advanced-login summary").click()
            await viewer.locator("#private-login").click()
            await viewer.locator("#login-return").click()
            await expect(viewer.locator("#joining-note")).to_contain_text("主機尚未上線")
            host = await open_device(browser, server, address, "Lab PC", "Windows", "host")
            await viewer.bring_to_front()
            await viewer.evaluate("window.dispatchEvent(new Event('online'))")
            await expect(viewer.locator("#stage")).to_be_visible(timeout=15000)
            await expect(viewer.locator("#first-picture")).to_be_hidden()
            await expect(host.locator("#connected-count")).to_have_text("1")
            await expect(host.get_by_role("button", name="中斷連線")).to_be_visible()
            await expect(host.get_by_role("button", name="允許操作")).to_have_count(0)

    async def test_switch_paired_hosts_and_reconnect_only_the_active_one(self):
        async with AsyncExitStack() as stack:
            root = Path(stack.enter_context(TemporaryDirectory()))
            relay = await stack.enter_async_context(TestServer(relay_app()))
            address = str(relay.make_url("/")).rstrip("/")
            browser = await launch_browser(stack)
            hosts = []
            for name, platform, width in (("Lab Windows", "Windows", 320), ("Lab Ubuntu", "Linux", 384)):
                a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
                update(root / name, "save", dict(listen=a, dial=b, name="Phone", address=address, grant="control"))
                update(root / "phone", "save", dict(listen=b, dial=a, name=name, platform=platform, address=address, grant=""))
                screen = Screen(jpeg(Image.new("RGB", (width, 160), "green")))
                server = await stack.enter_async_context(TestServer(create_app("host", RecordingDesktop(),
                    device_store=root / name, primary_capture=screen)))
                hosts.append(await open_device(browser, server, address, name, platform, "host"))
            local = await stack.enter_async_context(TestServer(create_app("local", RecordingDesktop(),
                device_store=root / "phone", primary_capture=Screen(b""))))
            viewer = await browser.new_page()
            await viewer.add_init_script("""class InstrumentedSocket extends WebSocket {
                send(data) {
                    if (typeof data === 'string' && JSON.parse(data).role === 'viewer' && !JSON.parse(data).nonce.startsWith('55525031')) window.viewerSocket = this;
                    return super.send(data);
                }
            }
            window.WebSocket = InstrumentedSocket; window.RTCPeerConnection = undefined;""")
            await viewer.goto(str(local.make_url("/online.html")) + "#host=local")
            await expect(viewer.locator("#online-count")).to_have_text("2 台在線")
            await expect(viewer.locator('#remembered [data-state="online"]')).to_have_count(2)
            await expect(viewer.locator("#connected-count")).to_have_text("0")
            for host in hosts:
                await expect(host.locator("#connected-count")).to_have_text("0")
                await expect(host.locator("#devices .device")).to_have_count(0)
            await viewer.locator("#remembered button").filter(has_text="Lab Windows").click()
            await expect(viewer.locator("#detail-presence")).to_have_text("在線")
            await viewer.locator("#action-connect").click()
            await viewer.wait_for_function("() => document.querySelector('#picture').width === 320")
            await viewer.locator("#viewer-tools-toggle").click()
            await expect(viewer.locator("#switch-host option").last).to_have_text("Lab Ubuntu · Linux · 在線")
            await viewer.locator("#switch-host").select_option(label="Lab Ubuntu · Linux · 在線")
            await viewer.wait_for_function("() => document.querySelector('#picture').width === 384")
            await expect(hosts[0].locator("#connected-count")).to_have_text("0")
            await expect(hosts[1].locator("#connected-count")).to_have_text("1")
            await viewer.evaluate("window.viewerSocket.close()")
            await expect(viewer.locator("#joining-title")).to_contain_text("重新連接「Lab Ubuntu」")
            await expect(viewer.locator("#stage")).to_be_visible(timeout=15000)
            await expect(viewer.locator("#first-picture")).to_be_hidden()
            await expect(hosts[1].locator("#connected-count")).to_have_text("1")
            await hosts[1].get_by_role("button", name="中斷連線").click()
            await expect(viewer.locator("#stage")).to_be_hidden()
            await expect(viewer.locator("#joining")).to_be_hidden()

    async def test_linux_without_x11_reports_blocked_sharing_before_approval(self):
        class WaylandScreen(Screen):
            capture_blocked = "wayland"

            async def frame(self, **_settings):
                raise AssertionError("no capture before an available desktop")

        with TemporaryDirectory() as tmp, patch("server.app.platform.system", return_value="Linux"):
            desktop_app = create_app(
                "desktop", RecordingDesktop(), device_store=Path(tmp) / "desktop",
                primary_capture=WaylandScreen(b""),
            )
            phone_app = create_app("phone", RecordingDesktop(), device_store=Path(tmp) / "phone")
            async with AsyncExitStack() as stack:
                relay = await stack.enter_async_context(TestServer(relay_app()))
                site = await stack.enter_async_context(TestServer(desktop_app))
                mobile_site = await stack.enter_async_context(TestServer(phone_app))
                address = str(relay.make_url("/")).rstrip("/")
                browser = await launch_browser(stack)
                desktop = await open_device(browser, site, address, "Linux PC", "Linux", "desktop")
                await expect(desktop.locator("#host-capture-note")).to_contain_text("目前使用 Wayland")
                for view_only in (False, True):
                    phone = await browser.new_page(viewport={"width": 400, "height": 800})
                    await phone.add_init_script(f"localStorage.setItem('rc-relay', {json.dumps(address)});")
                    await phone.goto(str(mobile_site.make_url("/online.html")))
                    action = "#action-view" if view_only else "#action-connect"
                    await phone.locator("#self").click()
                    await phone.locator(action).click()
                    await phone.locator("#code").fill(await desktop.locator("#invite").input_value())
                    await expect(phone.locator("#message")).to_contain_text("改用 X11（Xorg）")
                    await expect(phone.locator("#stage")).to_be_hidden()
                    await expect(phone.locator("#joining")).to_be_hidden()
                    await expect(desktop.locator("#devices .device")).to_have_count(0)
                    await expect(phone.locator("#device-count")).to_have_text("0")
                    await expect(desktop.locator("#device-count")).to_have_text("0")
                    await phone.close()
                await expect(desktop.locator("#action-connect")).to_have_text("控制其他裝置")
                await desktop.locator("#action-connect").click()
                await expect(desktop.locator("#code")).to_be_visible()
                await desktop.locator("#self").click()
                await desktop.locator("#action-settings").click()
                await expect(desktop.locator("#settings-panel")).to_be_visible()

    async def test_scrolling_preserves_selected_resolution_and_uses_native_jpeg(self):
        source = Image.effect_noise((2560, 1760), 67).convert("RGB")
        draw = ImageDraw.Draw(source)
        draw.rectangle((0, 0, 2030, 1760), fill="#f1f4f9")
        for y in range(25, 1760, 44):
            draw.text((32, y), f"{y:04}   Desktop scrolling fixture", fill="#1f3456")
        # Scroll a viewport over a taller document so newly exposed rows must travel.
        images = [source.crop((0, y, 2560, y + 1440)) for y in range(0, 161, 32)]
        frames = {
            (edge, sharp): [PrimaryScreen._encode(image.copy(), edge, sharp) for image in images]
            for edge, sharp in [(2560, True), (1920, True)]
        }
        self.assertGreater(len(frames[2560, True][0]), 500000)

        class ScrollingScreen(Screen):
            position = 0

            async def frame(self, *, edge, sharp):
                # Represent a document updating at 12 Hz, independent of capture polling.
                await asyncio.sleep(1 / 12)
                self.position = (self.position + 1) % len(images)
                return frames[edge, sharp][self.position]

        with TemporaryDirectory() as tmp:
            desktop_db, device_db = Path(tmp) / "desktop", Path(tmp) / "viewer"
            native = RecordingDesktop()
            desktop = create_app("desktop", native, device_store=desktop_db, primary_capture=ScrollingScreen(b""))
            viewer = create_app("viewer", RecordingDesktop(), device_store=device_db, primary_capture=Screen(b""))
            async with AsyncExitStack() as stack:
                relay = await stack.enter_async_context(TestServer(relay_app()))
                desktop_site = await stack.enter_async_context(TestServer(desktop))
                viewer_site = await stack.enter_async_context(TestServer(viewer))
                address = str(relay.make_url("/")).rstrip("/")
                a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
                update(desktop_db, "save", dict(listen=a, dial=b, name="Controller", address=address, grant="control"))
                update(device_db, "save", dict(listen=b, dial=a, name="PC", platform="Windows", address=address, grant=""))
                browser = await launch_browser(stack)
                laptop = await open_device(browser, desktop_site, address, "PC", "Windows", "desktop")
                controller = os.environ.get("REMOTE_DESKTOP_PLATFORM", "Android")
                page = await open_device(browser, viewer_site, address, "Controller", controller, "viewer")
                await laptop.evaluate("""async () => {
                    const { Relay } = await import('/relay.mjs');
                    const send = Relay.prototype.sendImage;
                    window.relayFrames = [];
                    Relay.prototype.sendImage = function(id, bytes, ...options) {
                        const ref = bytes[0] === 0x55 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(4) : 0;
                        window.relayFrames.push([bytes[0], bytes.length, ref]);
                        return send.call(this, id, bytes, ...options);
                    };
                    const original = window.createImageBitmap;
                    window.hostDecodes = 0;
                    window.createImageBitmap = (...args) => {
                        window.hostDecodes++;
                        return original(...args);
                    };
                }""")
                await page.evaluate("""() => {
                    localStorage.setItem('rc-video-smooth', 'on');
                    const detail = document.querySelector('#detail-quality');
                    detail.value = 'sharp';
                    detail.dispatchEvent(new Event('change'));
                    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
                    window.painted = [];
                    CanvasRenderingContext2D.prototype.drawImage = function(...args) {
                        if (this.canvas.id === 'picture') window.painted.push(this.canvas.width);
                        return drawImage.apply(this, args);
                    };
                }""")
                await page.locator("#remembered button").first.click()
                await page.locator("#action-connect").click()
                canvas = page.locator("#picture")
                await page.wait_for_function("() => document.querySelector('#picture').width === 2560", timeout=25000)

                async def scroll():
                    return await canvas.evaluate("""async (canvas) => {
                        const rect = canvas.getBoundingClientRect();
                        const start = painted.length;
                        const timer = setInterval(() => canvas.dispatchEvent(new WheelEvent('wheel', {
                            bubbles: true, cancelable: true, deltaY: 54,
                            clientX: rect.left + rect.width / 2,
                            clientY: rect.top + rect.height / 2
                        })), 38);
                        await new Promise(done => setTimeout(done, 3000));
                        clearInterval(timer);
                        return painted.slice(start);
                    }""")

                full = await scroll()
                self.assertGreaterEqual(len(full), 3)
                self.assertEqual(set(full), {2560})
                packets = await laptop.evaluate("window.relayFrames")
                patches = [size for marker, size, _ in packets if marker == 0x55]
                self.assertGreater(len({ref for marker, _, ref in packets if marker == 0x55}), 1)
                self.assertTrue(patches, packets[:12])
                self.assertLess(max(patches), len(frames[2560, True][0]) // 5)
                print(f"Full JPEG {len(frames[2560, True][0]):,} bytes; largest row update {max(patches):,} bytes.", flush=True)
                self.assertFalse(native.wheel.empty())
                await expect(page.locator("#smooth-scroll")).to_have_count(0)
                await page.locator("#quality").evaluate("""(field) => {
                    field.value = '1920';
                    field.dispatchEvent(new Event('change'));
                }""")
                await page.wait_for_function("() => document.querySelector('#picture').width === 1920", timeout=25000)
                lower = await scroll()
                self.assertGreaterEqual(len(lower), 3)
                self.assertEqual(set(lower), {1920})
                self.assertEqual(await laptop.evaluate("window.hostDecodes"), 0)
                print(f"{controller}: {len(full)} frames at 2560px and {len(lower)} at 1920px over 3s each. "
                      "The host did not decode either stream.", flush=True)

    async def test_phone_switches_monitors_and_clicks_the_visible_screen(self):
        primary = Monitor("main", (0, 0, 640, 360), True)
        hdmi = Monitor("hdmi", (-480, 0, 0, 640))

        class TwoScreens(Screen):
            windows_screenshots = True
            screenshots = []
            monitors = [primary, hdmi]

            def displays(self):
                return self.monitors

            async def screenshot(self, mode, monitor):
                self.screenshots.append((mode, monitor.id))
                return "Uniway_screenshot.png" if mode == "save" else None

            async def frame(self, *, edge, sharp, monitor=None):
                if monitor is None:
                    monitor = self.monitors[0]
                return jpeg(Image.new("RGB", monitor.size, "green" if monitor.primary else "red"))

        class DesktopWithMonitors(RecordingDesktop):
            def apply(self, event, monitor=None):
                super().apply(dict(event, monitor=monitor.id if monitor else None))

        with TemporaryDirectory() as tmp:
            desktop_db, phone_db = Path(tmp) / "desktop", Path(tmp) / "phone"
            native, screens = DesktopWithMonitors(), TwoScreens(b"")
            host = create_app("desktop", native, device_store=desktop_db, primary_capture=screens)
            viewer = create_app("phone", RecordingDesktop(), device_store=phone_db, primary_capture=Screen(b""))
            async with AsyncExitStack() as stack:
                relay = await stack.enter_async_context(TestServer(relay_app()))
                laptop = await stack.enter_async_context(TestServer(host))
                handset = await stack.enter_async_context(TestServer(viewer))
                address = str(relay.make_url("/")).rstrip("/")
                a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
                update(desktop_db, "save", dict(listen=a, dial=b, name="Phone", platform="Android", address=address, grant="control"))
                update(phone_db, "save", dict(listen=b, dial=a, name="PC", platform="Windows", address=address, grant=""))
                browser = await launch_browser(stack)
                await open_device(browser, laptop, address, "PC", "Windows", "desktop")
                phone = await open_device(browser, handset, address, "Phone", "Android", "phone")
                await phone.locator("#remembered button").first.click()
                await phone.locator("#action-connect").click()
                button = phone.locator("#switch-display")
                picture = phone.locator("#picture")
                await expect(button).to_have_text("螢幕 1 / 2")
                await phone.wait_for_function("() => document.querySelector('#picture').width === 640")
                handle = phone.locator("#viewer-tools-toggle")
                await handle.focus()
                await handle.press("Enter")
                await expect(handle).to_have_attribute("aria-expanded", "true")
                await handle.press("Escape")
                await expect(handle).to_have_attribute("aria-expanded", "false")
                for width, height in [(1280, 720), (360, 640), (320, 460), (800, 360), (640, 240)]:
                    await phone.set_viewport_size({"width": width, "height": height})
                    await handle.click()
                    await phone.locator("#video-menu summary").click()
                    menu = phone.locator("#viewer-tools")
                    rail = await menu.bounding_box()
                    self.assertGreaterEqual(rail["x"], 0)
                    self.assertGreaterEqual(rail["y"], 0)
                    self.assertLessEqual(rail["x"] + rail["width"], width)
                    self.assertLessEqual(rail["y"] + rail["height"], height)
                    await phone.locator("#fps").scroll_into_view_if_needed()
                    self.assertTrue(await phone.locator("#fps").evaluate("""field => {
                        const r = field.getBoundingClientRect();
                        return document.elementFromPoint(r.x + r.width/2, r.y + r.height/2) === field;
                    }"""))
                    await handle.click()
                    await expect(menu).to_be_hidden()
                    self.assertTrue(await phone.evaluate("""async () => {
                        const {pictureBounds} = await import('/input.mjs');
                        const canvas = document.querySelector('#picture');
                        const r = pictureBounds(canvas);
                        return [4, 22, 48].every(offset =>
                            document.elementFromPoint(r.left + r.width - offset, r.top + 8) === canvas);
                    }"""))
                await phone.set_viewport_size({"width": 360, "height": 420})
                await handle.click()
                await phone.locator("#video-menu summary").click()
                await phone.locator("#view-scale").select_option("native")
                await phone.locator("#video-menu summary").click()
                pan = phone.locator("#pan-view")
                await expect(pan).to_be_visible()
                await pan.click(position={"x": 2, "y": 10})
                await phone.wait_for_function("() => document.querySelector('#screen-viewport').scrollLeft === 0")
                await phone.mouse.click(80, 210)
                async with asyncio.timeout(5):
                    while (event := await native.events.get())["kind"] != "button" or not event["down"]:
                        pass
                self.assertAlmostEqual(event["x"], 80 / 640, places=2)
                self.assertAlmostEqual(event["y"], 0.5, places=2)
                await pan.press("ArrowRight")
                await phone.wait_for_function("() => document.querySelector('#screen-viewport').scrollLeft > 0")
                await handle.click()
                await phone.locator("#video-menu summary").click()
                await phone.locator("#view-scale").select_option("fit")
                await phone.locator("#video-menu summary").click()
                await expect(pan).to_be_hidden()
                await phone.set_viewport_size({"width": 1000, "height": 640})
                await button.click()
                await expect(button).to_have_text("螢幕 2 / 2")
                await phone.wait_for_function("""() => {
                    const canvas = document.querySelector('#picture');
                    return canvas.height === 640 &&
                      canvas.getContext('2d').getImageData(10,10,1,1).data[0] > 220;
                }""")
                await picture.click()
                async with asyncio.timeout(5):
                    while (event := await native.events.get())["kind"] != "button" or not event["down"]:
                        pass
                self.assertEqual(event["monitor"], "hdmi")
                menu = phone.locator("#screenshot-menu summary")
                notice = phone.locator("#screenshot-status")
                await handle.click()
                await menu.click()
                await phone.locator("#save-screenshot").click()
                await expect(notice).to_contain_text("Uniway_screenshot.png")
                await asyncio.sleep(0.7)
                await menu.click()
                await phone.locator("#open-snip").click()
                await expect(notice).to_contain_text("請在遠端 Windows 畫面框選")
                await asyncio.sleep(0.7)
                await notice.evaluate("(notice) => { notice.textContent = ''; }")
                await phone.keyboard.press("Control+Alt+Shift+S")
                await expect(notice).to_contain_text("請在遠端 Windows 畫面框選")
                expected = [("save", "hdmi"), ("snip", "hdmi"), ("snip", "hdmi")]
                if os.environ.get("REMOTE_BROWSER", "chromium") == "chromium":
                    await asyncio.sleep(0.7)
                    await notice.evaluate("(notice) => { notice.textContent = ''; }")
                    await phone.keyboard.press("PrintScreen")
                    await expect(notice).to_contain_text("請在遠端 Windows 畫面框選")
                    expected.append(("snip", "hdmi"))
                self.assertEqual(screens.screenshots, expected)
                screens.monitors = [primary]
                await expect(button).to_be_hidden()
                await phone.wait_for_function("() => document.querySelector('#picture').width === 640")
                await expect(phone.locator("#first-picture")).to_be_hidden()

    async def test_open_phone_screen_from_an_active_incoming_connection(self):
        desktop_platform = os.environ.get("REMOTE_DESKTOP_PLATFORM", "Darwin")
        mac, phone = RecordingDesktop(), RecordingDesktop()
        for device in (mac, phone):
            device.capabilities = {
                **device.capabilities, "control": False, "controlHint": "鍵鼠操作尚未開啟"
            }
        phone.capabilities["controlReason"] = "unavailable"
        report = {"application": "/Applications/RemoteControl.app", "accessibility": True,
                  "postEvents": False, "screen": True, "relaunch": True}
        mac.mac_permissions = Mock(return_value=report)
        mac.request_control = Mock()
        with TemporaryDirectory() as tmp:
            mac_db, phone_db = Path(tmp) / "mac.db", Path(tmp) / "phone.db"
            mac_screen = Screen(jpeg(Image.new("RGB", (480, 320), (25, 57, 220))))
            with patch("server.app.platform.system", return_value="Darwin"):
                mac_app = create_app("mac", mac, device_store=mac_db, primary_capture=mac_screen)
            phone_app = create_app("phone", phone, device_store=phone_db, primary_capture=Screen(phone_frame()))
            async with AsyncExitStack() as stack:
                relay = await stack.enter_async_context(TestServer(relay_app()))
                mac_site = await stack.enter_async_context(TestServer(mac_app))
                phone_site = await stack.enter_async_context(TestServer(phone_app))
                address = str(relay.make_url("/")).rstrip("/")
                a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
                update(mac_db, "save", dict(listen=a, dial=b, name="Samsung", platform="Android", address=address, grant="view"))
                update(phone_db, "save", dict(listen=b, dial=a, name="Computer", platform=desktop_platform, address=address, grant="view"))

                browser = await launch_browser(stack)
                laptop = await open_device(browser, mac_site, address, "Computer", desktop_platform, "mac")
                handset = await open_device(browser, phone_site, address, "Samsung", "Android", "phone")

                if desktop_platform == "Darwin":
                    await laptop.locator('nav [data-page="settings"]').click()
                    await expect(laptop.locator("#mac-app-path")).to_contain_text(report["application"])
                    await expect(laptop.locator("#mac-access")).to_contain_text("鍵鼠事件 尚未取得")
                    await expect(laptop.locator("#mac-request")).to_be_hidden()
                    await expect(laptop.locator("#mac-relaunch")).to_be_visible()
                    report["postEvents"] = True
                    await laptop.locator("#mac-check").click()
                    await expect(laptop.locator("#mac-access")).to_contain_text("鍵鼠事件 已允許")
                    mac.request_control.assert_not_called()
                    await laptop.locator('nav [data-page="devices"]').click()

                await handset.locator("#remembered button").first.click()
                await handset.locator("#action-view").click()
                await expect(laptop.locator("#connected-list")).to_contain_text("正在觀看本機")
                await handset.wait_for_function("""() => {
                  const canvas = document.querySelector('#picture');
                  const pixel = canvas.getContext('2d').getImageData(canvas.width/2, canvas.height/2, 1, 1).data;
                  return pixel[2] > 180 && pixel[0] < 65 && pixel[1] < 85;
                }""", timeout=15000)

                await laptop.locator("#connected-list").get_by_role("button", name="操作手機").click()
                await expect(laptop.locator("#joining")).to_be_visible()
                await expect(laptop.locator("#stage")).to_be_hidden()
                await expect(handset.locator("#incoming-requests")).to_be_visible()
                self.assertTrue(phone.events.empty())
                phone.capabilities["control"] = True
                await handset.locator("#incoming-requests").get_by_role("button", name="允許操作").click()
                await visible_phone(laptop)
                await expect(laptop.locator("#view-mode")).to_be_hidden()
                await laptop.locator("#picture").click()
                for down in (True, False):
                    async with asyncio.timeout(5):
                        event = await phone.events.get()
                        while event["kind"] != "button":
                            event = await phone.events.get()
                        self.assertEqual(event["down"], down)
                await laptop.locator("#viewer-tools-toggle").click()
                await laptop.locator("#leave").click()
                await expect(laptop.locator("#connected-count")).to_have_text("1")
                await expect(handset.locator("#stage")).to_be_visible()

                phone.capabilities["control"] = False
                await laptop.locator("#remembered button").first.click()
                await laptop.locator("#action-connect").click()
                await laptop.get_by_role("button", name="先觀看畫面").click()
                await visible_phone(laptop)
                await expect(laptop.locator("#view-mode")).to_be_visible()
                while not phone.events.empty():
                    phone.events.get_nowait()
                await laptop.locator("#picture").click()
                with self.assertRaises(asyncio.TimeoutError):
                    await asyncio.wait_for(phone.events.get(), 0.25)
                phone.capabilities["control"] = True
                await laptop.locator("#viewer-tools-toggle").click()
                await laptop.locator("#ask-control").click()
                await visible_phone(laptop)
                await expect(laptop.locator("#view-mode")).to_be_hidden()
                await expect(handset.locator("#incoming-requests")).to_be_hidden()

    async def test_phone_receives_the_requested_desktop_detail_and_resolution(self):
        # Small colored stems are sensitive to chroma subsampling. The textured area
        # makes even a single source image larger than one deployed relay packet.
        source = Image.new("RGB", (2560, 1440), "white")
        source.paste(Image.effect_noise((1500, 1400), 75).convert("RGB"), (900, 120))
        drawn = ImageDraw.Draw(source)
        sample = (32, 32, 288, 96)
        drawn.rectangle(sample, fill=(0, 117, 0))
        for y in range(32, 92, 12):
            drawn.text((33, y), "Uniway Remote   RGB   0123456789", fill=(239, 25, 25))
        encoded = {}

        class DetailedScreen(Screen):
            async def frame(self, *, edge, sharp):
                if (edge, sharp) not in encoded:
                    encoded[edge, sharp] = PrimaryScreen._encode(source.copy(), edge, sharp)
                return encoded[edge, sharp]

        with TemporaryDirectory() as tmp:
            desktop_db, phone_db = Path(tmp)/"desktop", Path(tmp)/"phone"
            desktop_app = create_app("desktop", RecordingDesktop(), device_store=desktop_db,
                                     primary_capture=DetailedScreen(b""))
            phone_app = create_app("phone", RecordingDesktop(), device_store=phone_db, primary_capture=Screen(phone_frame()))
            async with AsyncExitStack() as stack:
                relay = await stack.enter_async_context(TestServer(relay_app()))
                site = await stack.enter_async_context(TestServer(desktop_app))
                mobile_site = await stack.enter_async_context(TestServer(phone_app))
                address = str(relay.make_url("/")).rstrip("/")
                a, b = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
                update(desktop_db, "save", dict(listen=a, dial=b, name="Phone", platform="Android", address=address, grant="view"))
                update(phone_db, "save", dict(listen=b, dial=a, name="Desktop", platform="Windows", address=address, grant=""))
                browser = await launch_browser(stack)
                desktop = await open_device(browser, site, address, "Desktop", "Windows", "desktop")
                await desktop.evaluate("""() => {
                  const original = WebSocket.prototype.send;
                  WebSocket.prototype.send = function(message) {
                    if (typeof message === 'string') {
                      const data = JSON.parse(message);
                      if (data.type === 'primary-frame') window.testCaptureRequest = data;
                    }
                    return original.call(this, message);
                  };
                }""")
                phone = await open_device(browser, mobile_site, address, "Phone", "Android", "phone")
                await phone.locator("#detail-quality").evaluate("field => { field.value = 'sharp'; field.dispatchEvent(new Event('change')); }")
                await phone.locator("#remembered button").first.click()
                await phone.locator("#action-view").click()
                await phone.wait_for_function("() => document.querySelector('#picture').width === 2560", timeout=30000)
                await phone.locator("#viewer-tools-toggle").click()
                await phone.locator("#video-menu summary").click()
                await expect(phone.locator("#stats")).to_contain_text("2560 × 1440")
                await expect(phone.locator("#stats")).to_contain_text("清晰 JPEG")
                await expect(phone.locator("#resolution-note")).to_be_hidden()
                await phone.locator("#view-scale").select_option("native")
                self.assertEqual(await phone.locator("#picture").evaluate(
                    "c => [c.getBoundingClientRect().width * devicePixelRatio, c.getBoundingClientRect().height * devicePixelRatio]"
                ), [2560, 1440])
                await expect(phone.locator("#pan-view")).to_be_visible()
                await phone.locator("#view-scale").select_option("fit")
                read = """() => {
                    const sample = document.createElement('canvas');
                    sample.width = 256;
                    sample.height = 64;
                    sample.getContext('2d').drawImage(document.querySelector('#picture'), 32, 32, 256, 64, 0, 0, 256, 64);
                    return sample.toDataURL('image/png').split(',')[1];
                }"""

                async def sample_image():
                    pixels = b64decode(await phone.evaluate(read))
                    with Image.open(BytesIO(pixels)) as image:
                        return image.convert("RGB")

                def text_error(image):
                    return sum(ImageStat.Stat(ImageChops.difference(source.crop(sample), image)).mean)/3
                sharp_pixels = await sample_image()
                self.assertGreater(len(encoded[2560, True]), 340000)
                await phone.locator("#detail-quality").select_option("balanced")
                await expect(phone.locator("#stats")).to_contain_text(re.compile(r"H\.264|中繼 JPEG"))
                await desktop.wait_for_function("() => window.testCaptureRequest?.sharp === false")
                async with asyncio.timeout(25):
                    while True:
                        standard_pixels = await sample_image()
                        if text_error(standard_pixels) > text_error(sharp_pixels) + 2:
                            break
                        await asyncio.sleep(0.1)
                await phone.locator("#fps").select_option("120")
                await desktop.wait_for_function("() => window.testCaptureRequest?.fps === 120 && window.testCaptureRequest.edge === 2560")
                await phone.locator("#quality").select_option("1920")
                await desktop.wait_for_function("() => window.testCaptureRequest?.fps === 120 && window.testCaptureRequest.edge === 1920")
                await phone.wait_for_function("() => document.querySelector('#picture').height === 1080")
                await phone.locator("#fps").select_option("30")
                await phone.locator("#quality").select_option("2560")
                await desktop.wait_for_function("() => window.testCaptureRequest?.fps === 30 && window.testCaptureRequest.edge === 2560")
                await phone.wait_for_function("() => document.querySelector('#picture').height === 1440")
                await phone.locator("#quality").select_option("1280")
                await phone.locator("#fps").select_option("60")
                await desktop.wait_for_function("() => window.testCaptureRequest?.fps === 60 && window.testCaptureRequest.edge === 1280")
                await phone.wait_for_function("() => document.querySelector('#picture').width === 1280", timeout=20000)
                self.assertEqual(await phone.locator("#picture").evaluate("c=>c.height"), 720)
                await expect(phone.locator("#stats")).to_contain_text("1280 × 720")
                await expect(phone.locator("#stats")).to_contain_text(re.compile(r"fps · (H\.264|中繼 JPEG)"))
                print(f"Desktop JPEG {len(encoded[2560, True]):,} bytes, decoded 2560x1440 to 1280x720. "
                      f"Colored-text mean error {text_error(sharp_pixels):.2f} clear vs {text_error(standard_pixels):.2f} standard.")
