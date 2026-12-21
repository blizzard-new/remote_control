import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestClient, TestServer

from native import startup
from server.app import create_app


class StartupTest(unittest.IsolatedAsyncioTestCase):
    registry = SimpleNamespace(HKEY_LOCAL_MACHINE=1, HKEY_CURRENT_USER=2)

    def test_sign_in_is_for_this_binary_and_respects_windows_disable(self):
        exe = r"C:\Program Files\Uniway\RemoteControlHost.exe"
        command = startup.sign_in_command(exe)
        self.assertEqual(command, f'"{exe}" --background')
        for value, approved, expected in (
            (command, FileNotFoundError(), "registered"),
            (command, b"\x02", "registered"),
            (command, b"\x03", "disabled"),
            (command.replace("Uniway", "Previous"), b"", "missing"),
            (exe, b"", "missing"),
            (FileNotFoundError(), b"", "missing"),
            (PermissionError(), b"", "unknown"),
        ):
            with self.subTest(expected=expected), patch.object(startup, "_read", side_effect=[value, approved]):
                self.assertEqual(startup._sign_in(self.registry, exe), expected)

    def test_login_service_must_be_automatic_and_running(self):
        for mode, running, expected in (
            (2, True, "running"), (2, False, "stopped"), (2, None, "unknown"),
            (3, True, "manual"), (4, False, "manual"),
            (FileNotFoundError(), None, "missing"), (PermissionError(), None, "unknown"),
        ):
            with self.subTest(expected=expected), patch.object(startup, "_read", side_effect=[mode]), \
                    patch.object(startup, "_service_running", return_value=running) as query:
                self.assertEqual(startup._provider(self.registry), expected)
                self.assertEqual(query.called, mode == 2)

    async def test_only_local_host_can_read_diagnostics(self):
        expected = {"signIn": "registered", "loginService": "missing"}
        with patch.object(startup, "windows_status", return_value=expected) as check, \
                patch("server.app.platform.system", return_value="Windows"):
            app = create_app("admin", Mock(), primary_capture=object())
            async with TestClient(TestServer(app)) as client:
                url = "/api/startup/status"
                headers = {"Origin": str(client.make_url("/").origin()), "X-Host-Token": "admin"}
                for bad in ({"Origin": "https://example.invalid"}, {"X-Host-Token": "untrusted"}):
                    response = await client.post(url, headers={**headers, **bad})
                    self.assertEqual(response.status, 403)
                check.assert_not_called()
                response = await client.post(url, headers=headers)
                self.assertEqual(await response.json(), expected)
                check.assert_called_once()
