import ctypes
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from native import session
from native.screen import PrimaryScreen


class WindowsSessionTest(unittest.TestCase):
    def test_query_uses_current_session_and_releases_wts_memory(self):
        block = session._SessionPrefix(1, 0, 11, 0, 0)
        freed = []

        def query(handle, session_id, kind, address, size):
            self.assertEqual((handle, session_id, kind), (None, 0xffffffff, 25))
            address._obj.value = ctypes.addressof(block)
            size._obj.value = ctypes.sizeof(block)
            return 1

        api = SimpleNamespace(WTSQuerySessionInformationW=query, WTSFreeMemory=lambda p: freed.append(p.value))
        with patch.object(session, "_wts", return_value=api):
            self.assertTrue(session._windows_locked())
            block.flags = 1
            self.assertFalse(session._windows_locked())
            block.level = 0
            self.assertIsNone(session._windows_locked())
        self.assertEqual(freed, [ctypes.addressof(block)] * 3)

    def test_transient_query_failure_cannot_resume_locked_session(self):
        state = session.SessionState()
        with patch.object(sys, "platform", "win32"), patch.object(
                session, "_windows_locked", side_effect=[True, None, OSError(), False]):
            self.assertTrue(state.check())
            self.assertTrue(state.check(refresh=True))
            self.assertTrue(state.check(refresh=True))
            self.assertFalse(state.check(refresh=True))

    def test_reused_windows_buffer_and_stream_switch_never_skip_a_changed_picture(self):
        screen = PrimaryScreen()
        raw = (ctypes.c_ubyte * 64)()
        screen._win_capture = SimpleNamespace(grab_raw=lambda m: ((0, 0, 4, 4), raw))
        with patch.object(sys, "platform", "win32"):
            def snapshot(dedupe=True):
                return screen._snapshot(1920, True, skip_duplicate=dedupe)
            first = snapshot()
            self.assertIsNone(snapshot())
            raw[0] = 255
            self.assertNotEqual(first, snapshot())
            raw[0] = 0
            self.assertEqual(first, snapshot(False))
            self.assertIsNone(screen._last_signature)
            raw[0] = 255
            self.assertIsNotNone(snapshot())
