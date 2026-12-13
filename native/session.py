"""Read the lock state of our own Windows login session, without opening another desktop."""
import ctypes
from functools import lru_cache
import sys
from time import monotonic


class _SessionPrefix(ctypes.Structure):
    # WTSINFOEXW.Level followed by an 8-byte aligned WTSINFOEX_LEVEL1_W union.
    _fields_ = [("level", ctypes.c_uint32), ("padding", ctypes.c_uint32),
                ("session_id", ctypes.c_uint32), ("state", ctypes.c_int32),
                ("flags", ctypes.c_int32)]


@lru_cache(maxsize=1)
def _wts():
    api = ctypes.WinDLL("wtsapi32")
    api.WTSQuerySessionInformationW.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_uint32)]
    api.WTSQuerySessionInformationW.restype = ctypes.c_int
    api.WTSFreeMemory.argtypes = [ctypes.c_void_p]
    api.WTSFreeMemory.restype = None
    return api


def _windows_locked():
    api = _wts()
    address = ctypes.c_void_p()
    size = ctypes.c_uint32()
    # WTS_CURRENT_SESSION, WTSSessionInfoEx. Windows 10/11 use 0 for LOCK.
    if not api.WTSQuerySessionInformationW(None, 0xffffffff, 25, ctypes.byref(address), ctypes.byref(size)):
        return None
    try:
        if address.value and size.value >= ctypes.sizeof(_SessionPrefix):
            info = _SessionPrefix.from_address(address.value)
            if info.level == 1 and info.flags in (0, 1):
                return info.flags == 0
        return None
    finally:
        api.WTSFreeMemory(address)


class SessionState:
    def __init__(self):
        self.locked = False
        self.next_poll = 0

    def check(self, *, refresh=False):
        if sys.platform != "win32":
            return False
        now = monotonic()
        if refresh or now >= self.next_poll:
            self.next_poll = now + 0.10
            try:
                locked = _windows_locked()
                if locked is not None:
                    self.locked = locked
            except (OSError, AttributeError):
                pass  # Do not resume a known locked session on a transient query failure.
        return self.locked
