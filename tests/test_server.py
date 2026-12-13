import asyncio
import tempfile
import unittest
from pathlib import Path
from socket import SHUT_RDWR
from unittest.mock import patch

from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer

from native.monitors import Monitor
from server.app import create_app
from server.__main__ import ice_configuration


class DesktopStub:
    capabilities = {"control": True, "privacy": True, "width": 1920, "height": 1080}

    def __init__(self):
        self.events = []
        self.releases = 0
        self.privacy_enabled = False

    def apply(self, event):
        self.events.append(event)

    def release(self):
        self.releases += 1

    def set_privacy(self, enabled):
        self.privacy_enabled = enabled


class SignalingTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.desktop = DesktopStub()
        self.assets = tempfile.TemporaryDirectory()
        self.addCleanup(self.assets.cleanup)
        self.ice = [{"urls": "stun:example.test:3478"}]
        self.client = TestClient(TestServer(create_app("admin", self.desktop, self.ice, Path(self.assets.name))))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def socket(self):
        return await self.client.ws_connect("/ws", origin=str(self.client.make_url("/").origin()))

    async def host(self):
        host = await self.socket()
        await host.send_json({"type": "host", "token": "admin"})
        hosted = await self.expect(host, "hosted")
        self.assertEqual(hosted["capabilities"], self.desktop.capabilities)
        return host, hosted["code"]

    async def expect(self, socket, kind):
        message = await socket.receive_json(timeout=5)
        self.assertEqual(message["type"], kind, message)
        return message

    async def join(self, host, code):
        viewer = await self.socket()
        await viewer.send_json({"type": "join", "code": code, "name": "Tablet"})
        pending = await self.expect(viewer, "pending")
        request = await self.expect(host, "request")
        self.assertEqual(request["id"], pending["id"])
        return viewer, request["id"]

    async def approve(self, host, viewer, peer_id, control, allow_privacy=True):
        await host.send_json({"type": "approve", "id": peer_id, "control": control, "allowPrivacy": allow_privacy})
        approved = await self.expect(viewer, "approved")
        self.assertEqual(approved, await self.expect(host, "approved"))
        self.assertEqual(approved["iceServers"], self.ice)
        self.assertEqual(approved["control"], control)

    async def test_copy_exports_only_fresh_text_to_the_authorized_controller(self):
        host, code = await self.host()
        viewer, view_id = await self.join(host, code)
        controller, control_id = await self.join(host, code)
        await self.approve(host, viewer, view_id, False)
        await self.approve(host, controller, control_id, True)
        revision = 0
        reads = []
        self.desktop.clipboard_revision = lambda: revision

        def read():
            reads.append(revision)
            return "重複複製也可以 📋"

        self.desktop.clipboard_text = read
        event = {"kind": "copy", "copyContext": 10, "copySerial": 1}
        await host.send_json({"type": "input", "id": view_id, "event": event})
        await self.expect(host, "error")
        self.assertEqual(self.desktop.events, [])
        await host.send_json({"type": "input", "id": control_id, "event": event})
        failed = await self.expect(host, "remote-copy")
        self.assertIn("error", failed)
        self.assertNotIn("text", failed)
        self.assertFalse(reads)

        def copy(_event):
            nonlocal revision
            revision += 1

        self.desktop.apply = copy
        for serial in (2, 3):
            event["copySerial"] = serial
            await host.send_json({"type": "input", "id": control_id, "event": event})
            result = await self.expect(host, "remote-copy")
            self.assertEqual((result["id"], result["serial"], result["text"]),
                             (control_id, serial, "重複複製也可以 📋"))
        self.assertEqual(reads, [1, 2])

    async def test_busy_desktop_capture_replies_with_the_request_number(self):
        started, finish = asyncio.Event(), asyncio.Event()
        picture = bytes.fromhex("ffd8ffd9")

        class SlowCapture:
            async def frame(self, *, edge, sharp):
                started.set()
                await finish.wait()
                return picture

            async def stop(self):
                pass

        self.client = TestClient(TestServer(create_app(
            "admin", self.desktop, self.ice, Path(self.assets.name), primary_capture=SlowCapture())))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        host, code = await self.host()
        viewer, peer = await self.join(host, code)
        await self.approve(host, viewer, peer, False)
        await host.send_json({"type": "primary-frame", "frame": 10})
        await asyncio.wait_for(started.wait(), 5)
        await host.send_json({"type": "primary-frame", "frame": 11})
        self.assertEqual((await self.expect(host, "capture-busy"))["frame"], 11)
        finish.set()
        self.assertEqual(await host.receive_bytes(timeout=5), (10).to_bytes(4, "big") + picture)
        await host.send_json({"type": "primary-frame", "frame": 11})
        self.assertEqual(await host.receive_bytes(timeout=5), (11).to_bytes(4, "big") + picture)
        await host.send_json({"type": "primary-frame", "frame": 12, "skipDuplicate": True})
        self.assertEqual((await self.expect(host, "capture-unchanged"))["frame"], 12)
        await host.send_json({"type": "primary-frame", "frame": 13, "edge": 2560, "skipDuplicate": True})
        self.assertEqual(await host.receive_bytes(timeout=5), (13).to_bytes(4, "big") + picture)
        await host.send_json({"type": "primary-frame"})
        self.assertEqual(await host.receive_bytes(timeout=5), picture)

    async def test_screenshot_requires_control_and_a_known_monitor(self):
        display = Monitor("hdmi", (-1024, 0, 0, 768))
        calls = []

        class Capture:
            windows_screenshots = True

            def displays(self):
                return [display]

            async def stop(self):
                pass

            async def screenshot(self, mode, monitor):
                calls.append((mode, monitor))
                return "Uniway_example.png"

        self.client = TestClient(TestServer(create_app(
            "admin", self.desktop, self.ice, Path(self.assets.name), primary_capture=Capture())))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        host, code = await self.host()
        viewer, view_id = await self.join(host, code)
        controller, control_id = await self.join(host, code)
        await self.approve(host, viewer, view_id, False)
        await self.approve(host, controller, control_id, True)

        async def screenshot(peer, screen, mode="save"):
            await host.send_json({"type": "screenshot", "id": peer, "screen": screen, "mode": mode})

        await screenshot(view_id, "hdmi")
        self.assertIn("error", await self.expect(viewer, "screenshot-result"))
        await screenshot(control_id, "disconnected")
        self.assertIn("error", await self.expect(controller, "screenshot-result"))
        self.assertEqual(calls, [])
        await screenshot(control_id, "hdmi")
        result = await self.expect(controller, "screenshot-result")
        self.assertEqual(result, {"type": "screenshot-result", "mode": "save", "filename": "Uniway_example.png"})
        self.assertEqual(calls, [("save", display)])

    async def test_two_viewers_and_one_controller(self):
        host, code = await self.host()
        viewer, peer = await self.join(host, code)
        controller, master = await self.join(host, code)
        event = {"kind": "wheel", "dx": 0.75, "dy": 0.5}
        await viewer.send_json({"type": "signal", "id": peer, "data": {"candidate": {}}})
        await self.expect(viewer, "error")
        await host.send_json({"type": "input", "id": master, "event": event})
        await self.expect(host, "error")
        await self.approve(host, controller, master, True)
        await host.send_json({"type": "approve", "id": peer, "control": True})
        await self.expect(host, "error")
        await self.approve(host, viewer, peer, False)
        await viewer.send_json({"type": "signal", "id": master, "data": {"candidate": {}}})
        await self.expect(viewer, "error")
        await host.send_json({"type": "input", "id": peer, "event": event})
        await self.expect(host, "error")
        await controller.send_json({"type": "input", "id": master, "event": event})
        await self.expect(controller, "error")
        self.assertEqual(self.desktop.events, [])
        await host.send_json({"type": "input", "id": master, "event": event})
        signal = {"type": "signal", "id": master, "data": {"description": {"type": "offer"}}}
        await host.send_json(signal)
        self.assertEqual(await self.expect(controller, "signal"), signal)
        self.assertEqual(self.desktop.events, [event])
        await host.send_json({"type": "privacy", "enabled": True})
        self.assertTrue((await self.expect(host, "privacy"))["enabled"])
        await controller.close()
        self.assertEqual((await self.expect(host, "left"))["id"], master)
        self.assertFalse((await self.expect(host, "privacy"))["enabled"])
        self.assertFalse(self.desktop.privacy_enabled)
        self.assertEqual(self.desktop.releases, 1)
        signal.update(id=peer, data={"candidate": {"candidate": "test"}})
        await viewer.send_json(signal)
        self.assertEqual(await self.expect(host, "signal"), signal)

    async def test_disconnect_rotates_invite_and_restores_privacy(self):
        host, code = await self.host()
        viewer, peer = await self.join(host, code)
        await self.approve(host, viewer, peer, True)
        await host.send_json({"type": "privacy", "enabled": True})
        await self.expect(host, "privacy")
        await host.close()
        self.assertEqual((await self.expect(viewer, "left"))["id"], peer)
        self.assertFalse(self.desktop.privacy_enabled)
        host, next_code = await self.host()
        self.assertNotEqual(code, next_code)
        stale = await self.socket()
        await stale.send_json({"type": "join", "code": code, "name": "old"})
        await self.expect(stale, "error")

    async def test_abrupt_controller_loss_restores_host(self):
        host, code = await self.host()
        viewer, peer = await self.join(host, code)
        await self.approve(host, viewer, peer, True)
        await host.send_json({"type": "privacy", "enabled": True})
        await self.expect(host, "privacy")
        # Simulate a tablet losing Wi-Fi without a WebSocket close frame.
        viewer.get_extra_info("socket").shutdown(SHUT_RDWR)
        self.assertEqual((await self.expect(host, "left"))["id"], peer)
        self.assertFalse((await self.expect(host, "privacy"))["enabled"])
        self.assertEqual(self.desktop.releases, 1)

    async def test_denied_and_expired_connections(self):
        host, code = await self.host()
        viewer, peer = await self.join(host, code)
        await host.send_json({"type": "deny", "id": peer})
        self.assertEqual(await self.expect(host, "denied"), await self.expect(viewer, "denied"))
        with patch("server.app.APPROVAL_SECONDS", 0):
            stale, _ = await self.join(host, code)
            await self.expect(stale, "denied")
            await self.expect(host, "denied")

    async def test_control_requires_separate_privacy_permission(self):
        host, code = await self.host()
        viewer, peer = await self.join(host, code)
        await self.approve(host, viewer, peer, True, allow_privacy=False)
        await host.send_json({"type": "privacy", "enabled": True})
        self.assertIn("error", await self.expect(host, "privacy"))
        self.assertFalse(self.desktop.privacy_enabled)

    async def test_emergency_privacy_release(self):
        host, code = await self.host()
        await host.send_json({"type": "privacy", "enabled": True})
        self.assertIn("error", await self.expect(host, "privacy"))
        viewer, peer = await self.join(host, code)
        await self.approve(host, viewer, peer, True)
        await host.send_json({"type": "privacy", "enabled": True})
        await self.expect(host, "privacy")
        self.desktop.privacy_enabled = False
        self.assertFalse((await self.expect(host, "privacy"))["enabled"])

    async def test_host_secret_loopback_and_origin(self):
        for origin in (None, "https://other.test"):
            with self.assertRaises(WSServerHandshakeError) as exc:
                await self.client.ws_connect("/ws", origin=origin)
            self.assertEqual(exc.exception.status, 403)
        socket = await self.socket()
        await socket.send_json({"type": "host", "token": "wrong"})
        await self.expect(socket, "error")
        with patch("server.app.is_loopback", return_value=False):
            socket = await self.socket()
            await socket.send_json({"type": "host", "token": "admin"})
            await self.expect(socket, "error")
        await self.host()
        other = await self.socket()
        await other.send_json({"type": "host", "token": "admin"})
        await self.expect(other, "error")

    def test_ice_configuration(self):
        self.assertEqual(ice_configuration('[{"urls":["turn:relay.test"]}]'), [{"urls": ["turn:relay.test"]}])
        for bad in ('5', '[{}]', '[{"urls": []}]', '[{"urls": "https://example.test"}]'):
            with self.assertRaises(ValueError):
                ice_configuration(bad)

    async def test_local_clipboard_api_requires_host_token_and_reads_writes(self):
        state = {"rev": 5, "text": "初始內容"}
        self.desktop.clipboard_revision = lambda: state["rev"]
        self.desktop.clipboard_text = lambda: state["text"]

        def copy_text(value):
            state["rev"] += 1
            state["text"] = value

        self.desktop.copy_text = copy_text
        origin = str(self.client.make_url("/").origin())
        for caller, tok in [(origin, "wrong"), ("https://evil.invalid", "admin")]:
            resp = await self.client.post("/api/clipboard", json={"action": "revision"},
                                          headers={"Origin": caller, "X-Host-Token": tok})
            self.assertEqual(resp.status, 403)
        headers = {"Origin": origin, "X-Host-Token": "admin"}
        resp = await self.client.post("/api/clipboard", json={"action": "revision"}, headers=headers)
        self.assertEqual(resp.status, 200)
        self.assertEqual(await resp.json(), {"revision": 5, "supported": True})
        resp = await self.client.post("/api/clipboard", json={"action": "read"}, headers=headers)
        self.assertEqual(await resp.json(), {"revision": 5, "text": "初始內容"})
        resp = await self.client.post("/api/clipboard", json={"action": "write", "text": "同步文字"}, headers=headers)
        self.assertEqual(resp.status, 200)
        self.assertEqual(await resp.json(), {"ok": True, "revision": 6})
        self.assertEqual(state["text"], "同步文字")

    async def test_continuous_host_clipboard_sync_and_echo_suppression(self):
        clip = {"rev": 10, "text": "連線前的私密剪貼簿"}
        reads = []
        self.desktop.clipboard_revision = lambda: clip["rev"]

        def read_text():
            reads.append(clip["rev"])
            return clip["text"]

        def apply(event):
            self.desktop.events.append(event)
            if event["kind"] in ("clipboard-set", "paste"):
                clip["rev"] += 1
                clip["text"] = event["text"]

        self.desktop.clipboard_text = read_text
        self.desktop.apply = apply
        host, code = await self.host()
        controller, control_id = await self.join(host, code)
        await self.approve(host, controller, control_id, True)
        # Pre-existing clipboard must not be read or exported on connection.
        await asyncio.sleep(0.35)
        self.assertEqual(reads, [])
        # Incoming controller clipboard-set must NOT echo back as clipboard-sync.
        await host.send_json({"type": "input", "id": control_id, "event": {"kind": "clipboard-set", "text": "從控制端複製"}})
        await asyncio.sleep(0.35)
        self.assertEqual(clip["text"], "從控制端複製")
        self.assertEqual(reads, [])
        # A fresh copy on the host (e.g. clicking a webpage Copy button) pushes clipboard-sync automatically.
        clip["rev"] += 1
        clip["text"] = "被控端網頁按鈕複製"
        synced = await self.expect(host, "clipboard-sync")
        self.assertEqual((synced["id"], synced["text"]), (control_id, "被控端網頁按鈕複製"))

    async def test_input_event_wakes_frame_capture_immediately(self):
        picture = bytes.fromhex("ffd8ffd9")

        class FastCapture:
            supports_fast_frame = True

            def __init__(self):
                self.calls = []

            async def frame(self, *, edge, sharp, motion=False, skip_duplicate=False):
                self.calls.append((edge, sharp, motion, skip_duplicate))
                return picture

            async def stop(self):
                pass

        capture = FastCapture()
        self.client = TestClient(TestServer(create_app(
            "admin", self.desktop, self.ice, Path(self.assets.name), primary_capture=capture)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        host, code = await self.host()
        controller, control_id = await self.join(host, code)
        await self.approve(host, controller, control_id, True)
        # First frame establishes last_capture.
        await host.send_json({"type": "primary-frame", "frame": 1, "fps": 30, "motion": True})
        self.assertEqual(await host.receive_bytes(timeout=5), (1).to_bytes(4, "big") + picture)
        self.assertEqual(capture.calls[-1], (1920, False, True, False))
        # Request a second frame at 30fps (33ms interval) then wake immediately with a click.
        start = asyncio.get_running_loop().time()
        await host.send_json({"type": "primary-frame", "frame": 2, "fps": 30, "motion": True})
        await host.send_json({"type": "input", "id": control_id, "event": {"kind": "button", "button": 0, "down": True, "x": 0.5, "y": 0.5}})
        self.assertEqual(await host.receive_bytes(timeout=5), (2).to_bytes(4, "big") + picture)
        elapsed = asyncio.get_running_loop().time() - start
        self.assertLess(elapsed, 0.025)

    async def test_locked_session_stops_media_and_input_without_revoking_approval(self):
        class Capture:
            locked = True
            calls = 0
            def session_locked(self, *, refresh=False):
                return self.locked
            async def frame(self, **kwargs):
                self.calls += 1
                return b'picture'
            async def stop(self):
                pass

        capture = Capture()
        clip = {"rev": 1}
        self.desktop.clipboard_revision = lambda: clip["rev"]
        self.desktop.clipboard_text = lambda: "新文字"
        self.client = TestClient(TestServer(create_app(
            "admin", self.desktop, self.ice, Path(self.assets.name), primary_capture=capture)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        host, code = await self.host()
        controller, control_id = await self.join(host, code)
        await self.approve(host, controller, control_id, True)
        frame = {"type": "primary-frame", "frame": 2, "skipDuplicate": True}
        event = {"type": "input", "id": control_id, "event": {"kind": "clipboard-set", "text": "hello"}}
        await host.send_json(frame)
        self.assertEqual((await self.expect(host, "capture-locked"))["frame"], 2)
        await host.send_json(event)
        clip["rev"] += 1
        await host.send_json(frame)
        await self.expect(host, "capture-locked")
        self.assertEqual(self.desktop.events, [])
        self.assertEqual(capture.calls, 0)
        capture.locked = False
        await host.send_json(frame)
        self.assertEqual(await host.receive_bytes(timeout=2), b'\0\0\0\2picture')
        await asyncio.sleep(0.25)
        await host.send_json(event)
        await host.send_json(frame)
        await self.expect(host, "capture-unchanged")
        self.assertEqual(self.desktop.events, [event["event"]])
        clip["rev"] += 1
        await self.expect(host, "clipboard-sync")

    async def test_early_input_wakes_do_not_accumulate_future_deadlines(self):
        from server.app import Room, Peer
        from unittest.mock import AsyncMock, Mock
        capture = Mock(supports_fast_frame=False, session_locked=None, frame=AsyncMock(return_value=b'x'))
        room = Room("admin", self.desktop, [], capture)
        room.host = AsyncMock()
        room.peers["controller"] = Mock(spec=Peer, approved=True)
        room.last_capture = 100.0
        with patch("server.app.perf_counter", return_value=100.001):
            for number in range(1, 21):
                room.capture_wake.set()
                await room.capture_frame(room.host, 60, 1920, False, None, number, False)
        self.assertLessEqual(room.last_capture, 100.001)

    async def test_early_timer_expiry_preserves_frame_pacing(self):
        from server.app import Room
        from unittest.mock import AsyncMock, Mock
        capture = Mock(supports_fast_frame=False, session_locked=None, frame=AsyncMock(return_value=b'x'))
        room = Room("admin", self.desktop, [], capture)
        room.host = AsyncMock()
        room.peers["controller"] = Mock(approved=True)
        room.last_capture = 100.0

        async def early_timeout(wait, timeout):
            wait.close()
            raise TimeoutError

        with patch("server.app.perf_counter", return_value=100.004), \
                patch("server.app.asyncio.wait_for", early_timeout):
            await room.capture_frame(room.host, 60, 1920, False, None, 1, False)
        self.assertAlmostEqual(room.last_capture, 100.0 + 1 / 60)
