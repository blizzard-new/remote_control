import asyncio
import secrets
import sys
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestClient, TestServer

from native import lock_screen
from server.app import create_app
from server.pairings import update


def pairing():
    return {"name": "Tablet", "address": "https://example.invalid", "platform": "Android",
            "listen": secrets.token_urlsafe(24), "dial": secrets.token_urlsafe(24), "grant": "control"}


class LockTests(unittest.IsolatedAsyncioTestCase):
    def test_exclusive_local_listener(self):
        psutil = Mock(CONN_LISTEN="LISTEN")
        service = psutil.win_service_get.return_value
        service.status.return_value = "running"
        service.pid.return_value = 13

        def listener(ip, port=5900):
            return SimpleNamespace(status="LISTEN", laddr=(ip, port), pid=13)

        local = listener("127.0.0.1")
        with patch.dict(sys.modules, {"psutil": psutil}):
            for listeners, expected in [([], False), ([local], True), ([listener("0.0.0.0")], False),
                                        ([local, listener("::")], False), ([local, listener("127.0.0.1", 5800)], False)]:
                psutil.net_connections.return_value = listeners
                self.assertIs(lock_screen.configured(), expected)

    async def test_setup_requires_local_unlocked_owner_and_full_pair_match(self):
        pair = pairing()
        with TemporaryDirectory() as tmp, patch("server.app.platform.system", return_value="Windows"), \
                patch.object(lock_screen.session, "_windows_locked", return_value=False) as locked, \
                patch.object(lock_screen, "credential") as cred, patch.object(lock_screen, "display") as display:
            path = Path(tmp) / "pairings"
            update(path, "save", pair)
            capture = Mock(session_locked=Mock(return_value=False))
            server = TestServer(create_app("local", Mock(), device_store=path, primary_capture=capture))
            async with TestClient(server) as client:
                url = "/api/startup/lock"
                headers = {"Origin": str(client.make_url("/").origin()), "X-Host-Token": "local"}
                req = {"action": "enable", "pair": pair, "secret": "test-key"}

                async def post(expected, data=req, auth=headers):
                    response = await client.post(url, headers=auth, json=data)
                    self.assertEqual(response.status, expected)
                    self.assertNotIn("test-key", await response.text())

                await post(403, auth={})
                await post(403, auth={**headers, "Origin": "https://example.invalid"})
                await post(409, {**req, "pair": dict(pair, dial=pairing()["dial"])})
                await post(400, {**req, "secret": "12345678"})
                locked.return_value = True
                await post(409)
                locked.return_value = False
                update(path, "save", dict(pair, grant="view"))
                await post(409)
                display.assert_not_called()
                update(path, "save", pair)
                await post(200)
                cred.assert_called_once()
                self.assertEqual(cred.call_args.args[1:], ("save", "test-key"))
                self.assertNotIn(b"test-key", path.read_bytes())
                await post(200, {"action": "disable", "pair": pair})
                self.assertEqual(cred.call_args.args[1], "delete")
                cred.reset_mock()
                response = await client.post("/api/paired", headers=headers, json={"action": "forget", "item": pair})
                self.assertEqual(response.status, 200)
                self.assertEqual(cred.call_args.args[1], "delete")

    async def test_cannot_send_keys_before_first_frame_or_after_unlock(self):
        client = Mock()
        ready, show = asyncio.Event(), asyncio.Event()

        @asynccontextmanager
        async def display(password):
            yield client

        async def frames(_):
            await show.wait()
            yield "frame"
            await asyncio.Event().wait()

        async def publish(frame):
            ready.set()

        with patch.object(lock_screen, "credential", return_value="test-key"), \
                patch.object(lock_screen, "display", display), patch.object(lock_screen, "frames", frames), \
                patch.object(lock_screen, "is_locked_console", return_value=True) as locked:
            view = lock_screen.LockedDisplay(pairing(), lambda: True, publish)
            view.gesture({"key": "Enter"})
            show.set()
            await asyncio.wait_for(ready.wait(), 3)
            for event in ({"key": "Ctrl"}, {"key": "90"}, {"text": "paste"}, {"tap": True, "x": -1, "y": .5}):
                view.gesture(event)
            client.keyEvent.assert_not_called()
            client.pointerEvent.assert_not_called()
            view.gesture({"key": "4"})
            view.gesture({"key": "4"})
            self.assertEqual(client.keyEvent.call_count, 4)
            locked.return_value = False
            view.gesture({"key": "Enter"})
            view.close()
            await asyncio.gather(view.task, return_exceptions=True)
            self.assertEqual(client.keyEvent.call_count, 4)

    @unittest.skipUnless(sys.platform == "win32", "requires Windows Credential Manager")
    def test_random_test_credential_is_bound_to_pair(self):
        pair = pairing()
        secret = secrets.token_hex(4)
        try:
            lock_screen.credential(pair, "save", secret)
            self.assertEqual(lock_screen.credential(pair), secret)
            self.assertIsNone(lock_screen.credential(dict(pair, dial=pairing()["dial"])))
        finally:
            lock_screen.credential(pair, "delete")
        self.assertIsNone(lock_screen.credential(pair))

    @unittest.skipUnless(sys.platform == "win32", "requires Windows client dependencies")
    async def test_local_rfb_client_rejects_unauthenticated_server(self):
        from native.rfb_display import DisplayClient
        reader = asyncio.StreamReader()
        reader.feed_data(b"RFB 003.008\n" + bytes((1, 1)))
        reader.feed_eof()
        client = DisplayClient(reader, Mock(), "test-key")
        with self.assertRaises(PermissionError):
            await client.ready()
