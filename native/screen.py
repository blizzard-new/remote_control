"""Capture an approved desktop viewer's selected display."""
import asyncio
import ctypes
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from .session import SessionState
from io import BytesIO
from pathlib import Path
import platform
import subprocess
import sys
import tempfile

from PIL import Image, ImageGrab
from .linux import require_x11_display, X11SessionError


class _BitmapInfoHeader(ctypes.Structure):
    _fields_ = [
        ("biSize", ctypes.c_uint32),
        ("biWidth", ctypes.c_int32),
        ("biHeight", ctypes.c_int32),
        ("biPlanes", ctypes.c_uint16),
        ("biBitCount", ctypes.c_uint16),
        ("biCompression", ctypes.c_uint32),
        ("biSizeImage", ctypes.c_uint32),
        ("biXPelsPerMeter", ctypes.c_int32),
        ("biYPelsPerMeter", ctypes.c_int32),
        ("biClrUsed", ctypes.c_uint32),
        ("biClrImportant", ctypes.c_uint32),
    ]


class _WindowsFastCapture:
    """Reusable GDI DIBSection grabber avoiding per-frame allocations and CAPTUREBLT DWM stalls."""

    def __init__(self):
        self._user = ctypes.WinDLL("user32", use_last_error=True)
        self._gdi = ctypes.WinDLL("gdi32", use_last_error=True)
        if hasattr(self._user, "SetThreadDpiAwarenessContext"):
            self._user.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            self._user.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
        self._user.GetDC.argtypes = [ctypes.c_void_p]
        self._user.GetDC.restype = ctypes.c_void_p
        self._user.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        self._user.ReleaseDC.restype = ctypes.c_int
        self._user.GetSystemMetrics.argtypes = [ctypes.c_int]
        self._user.GetSystemMetrics.restype = ctypes.c_int
        self._gdi.CreateCompatibleDC.argtypes = [ctypes.c_void_p]
        self._gdi.CreateCompatibleDC.restype = ctypes.c_void_p
        self._gdi.DeleteDC.argtypes = [ctypes.c_void_p]
        self._gdi.DeleteDC.restype = ctypes.c_int
        self._gdi.CreateDIBSection.argtypes = [
            ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint,
            ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p, ctypes.c_uint32,
        ]
        self._gdi.CreateDIBSection.restype = ctypes.c_void_p
        self._gdi.SelectObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        self._gdi.SelectObject.restype = ctypes.c_void_p
        self._gdi.DeleteObject.argtypes = [ctypes.c_void_p]
        self._gdi.DeleteObject.restype = ctypes.c_int
        self._gdi.BitBlt.argtypes = [
            ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_uint32,
        ]
        self._gdi.BitBlt.restype = ctypes.c_int

        self._hdc_src = None
        self._hdc_mem = None
        self._hbmp = None
        self._old_obj = None
        self._bits = None
        self._buf = None
        self._size = (0, 0)

    def _ensure(self, width, height):
        if self._hdc_src is None:
            self._hdc_src = self._user.GetDC(None)
            if not self._hdc_src:
                raise OSError("無法取得 Windows 螢幕裝置內容。")
        if self._hdc_mem is None:
            self._hdc_mem = self._gdi.CreateCompatibleDC(self._hdc_src)
            if not self._hdc_mem:
                self.close()
                raise OSError("無法建立 Windows 記憶體畫布。")
        if self._size != (width, height) or self._hbmp is None:
            if self._hbmp is not None:
                if self._old_obj:
                    self._gdi.SelectObject(self._hdc_mem, self._old_obj)
                    self._old_obj = None
                self._gdi.DeleteObject(self._hbmp)
                self._hbmp = None
                self._bits = None
                self._buf = None
            bmi = _BitmapInfoHeader(
                ctypes.sizeof(_BitmapInfoHeader), width, -height, 1, 32, 0, 0, 0, 0, 0, 0,
            )
            bits = ctypes.c_void_p()
            hbmp = self._gdi.CreateDIBSection(
                self._hdc_mem, ctypes.byref(bmi), 0, ctypes.byref(bits), None, 0,
            )
            if not hbmp or not bits.value:
                self.close()
                raise OSError("無法建立 Windows 螢幕緩衝區。")
            self._hbmp = hbmp
            self._old_obj = self._gdi.SelectObject(self._hdc_mem, hbmp)
            self._bits = bits
            self._buf = (ctypes.c_ubyte * (width * height * 4)).from_address(bits.value)
            self._size = (width, height)

    def grab_raw(self, monitor):
        if hasattr(self._user, "SetThreadDpiAwarenessContext"):
            self._user.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
        if monitor is not None:
            left, top, right, bottom = monitor.bounds
            width, height = right - left, bottom - top
        else:
            left, top = 0, 0
            width = self._user.GetSystemMetrics(0)
            height = self._user.GetSystemMetrics(1)
        if width <= 0 or height <= 0:
            raise OSError("無法取得 Windows 螢幕尺寸。")
        self._ensure(width, height)
        # SRCCOPY avoids CAPTUREBLT DWM flushes and cursor flicker on Windows 10/11.
        if not self._gdi.BitBlt(self._hdc_mem, 0, 0, width, height, self._hdc_src, left, top, 0x00CC0020):
            self.close()
            raise OSError("Windows 螢幕擷取失敗。")
        return (left, top, width, height), self._buf

    def close(self):
        if self._hdc_mem is not None:
            if self._old_obj is not None:
                self._gdi.SelectObject(self._hdc_mem, self._old_obj)
                self._old_obj = None
            if self._hbmp is not None:
                self._gdi.DeleteObject(self._hbmp)
                self._hbmp = None
            self._gdi.DeleteDC(self._hdc_mem)
            self._hdc_mem = None
        elif self._hbmp is not None:
            self._gdi.DeleteObject(self._hbmp)
            self._hbmp = None
        if self._hdc_src is not None:
            self._user.ReleaseDC(None, self._hdc_src)
            self._hdc_src = None
        self._bits = None
        self._buf = None
        self._size = (0, 0)


class PrimaryScreen:
    supports_fast_frame = True

    def __init__(self, desktop=None):
        self.lock = asyncio.Lock()
        self.mac_prompted = False
        self.desktop = desktop
        self._win_capture = None
        self._last_signature = None
        self._worker = None
        self._session = SessionState()

    def session_locked(self, *, refresh=False):
        return self._session.check(refresh=refresh)

    def x11_display(self):
        reason = getattr(self.desktop, "x11_session_issue", None)
        if reason:
            raise X11SessionError(reason)
        return require_x11_display()

    @property
    def capture_blocked(self):
        if sys.platform.startswith("linux"):
            try:
                self.x11_display()
            except X11SessionError as exc:
                return exc.reason
        return None

    def displays(self):
        if sys.platform == "win32":
            from .windows import windows_monitors
            return windows_monitors()
        if sys.platform == "darwin":
            from .macos import Quartz, display_bridge
            if int(platform.mac_ver()[0].split(".")[0]) >= 14 and hasattr(display_bridge(), "rc_capture_display_jpeg"):
                return Quartz().monitors()
        if sys.platform.startswith("linux") and self.desktop:
            return self.desktop.monitors()
        return []

    def _snapshot(self, edge, sharp, monitor=None, *, motion=False, skip_duplicate=False):
        if not skip_duplicate:
            self._last_signature = None
        if sys.platform == "darwin":
            # Source installs and older Macs use Apple's system capture tool.
            with tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "display.png"
                subprocess.run(["/usr/sbin/screencapture", "-x", "-D", "1", "-t", "png", str(path)],
                               check=True, timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                with Image.open(path) as image:
                    return self._encode(image, edge, sharp, motion=motion)
        if sys.platform == "win32":
            try:
                if self._win_capture is None:
                    self._win_capture = _WindowsFastCapture()
                bounds, raw = self._win_capture.grab_raw(monitor)
                if skip_duplicate:
                    # The DIB is overwritten by the next BitBlt. Keep one immutable
                    # copy only for JPEG relay, and compare bytes without hashing.
                    signature = (bounds, edge, sharp, motion, bytes(raw))
                    if signature == self._last_signature:
                        return None
                    self._last_signature = signature
                image = Image.frombuffer("RGB", (bounds[2], bounds[3]), raw, "raw", "BGRX", 0, 1)
                return self._encode(image, edge, sharp, motion=motion)
            except OSError:
                self._last_signature = None
                if self._win_capture is not None:
                    self._win_capture.close()
                with _windows_grab(monitor) as image:
                    return self._encode(image, edge, sharp, motion=motion)
        if sys.platform.startswith("linux"):
            display = self.x11_display()
            # Explicit X11 selection avoids platform tools or XWayland fallbacks.
            with ImageGrab.grab(xdisplay=display, bbox=monitor.bounds if monitor else None) as image:
                if skip_duplicate:
                    signature = (monitor.bounds if monitor else None, image.size, edge, sharp, motion, image.tobytes())
                    if signature == self._last_signature:
                        return None
                    self._last_signature = signature
                return self._encode(image, edge, sharp, motion=motion)
        with ImageGrab.grab(bbox=monitor.bounds if monitor else None,
                            all_screens=monitor is not None, include_layered_windows=True) as image:
            return self._encode(image, edge, sharp, motion=motion)

    @staticmethod
    def _encode(image, edge, sharp, *, motion=False):
        short = edge * 9 // 16
        bounds = (edge, short) if image.width >= image.height else (short, edge)
        if image.width > bounds[0] or image.height > bounds[1]:
            resample = Image.Resampling.LANCZOS if (sharp and not motion) else Image.Resampling.BILINEAR
            if image.readonly:
                image = image.copy()
            image.thumbnail(bounds, resample)
        use_sharp = sharp and not motion
        quality = 92 if use_sharp else (74 if motion else 80)
        subsampling = 0 if use_sharp else 2
        with BytesIO() as out:
            pixels = image if image.mode == "RGB" else image.convert("RGB")
            pixels.save(out, format="JPEG", quality=quality, subsampling=subsampling,
                        restart_marker_rows=1)
            return out.getvalue()

    def _mac_permission(self):
        cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
        cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
        cg.CGRequestScreenCaptureAccess.restype = ctypes.c_bool
        if cg.CGPreflightScreenCaptureAccess():
            return
        if not self.mac_prompted:
            self.mac_prompted = True
            if cg.CGRequestScreenCaptureAccess():
                return
        raise PermissionError("macOS 尚未允許這個程序擷取螢幕。若系統已允許 RemoteControl，請重新開啟程式。")

    def _frame(self, edge, sharp, monitor=None, *, motion=False, skip_duplicate=False):
        if sys.platform == "darwin":
            from .macos import capture_jpeg, display_bridge
            if int(platform.mac_ver()[0].split(".")[0]) >= 14:
                bridge = display_bridge()
                if bridge is not None:
                    return capture_jpeg(bridge, edge, sharp and not motion, int(monitor.id) if monitor else 0)
            self._mac_permission()
        return self._snapshot(edge, sharp, monitor, motion=motion, skip_duplicate=skip_duplicate)

    async def frame(self, edge=1920, sharp=False, monitor=None, *, motion=False, skip_duplicate=False):
        async with self.lock:
            work = partial(self._frame, edge, sharp, monitor, motion=motion, skip_duplicate=skip_duplicate)
            if sys.platform != "win32":
                return await asyncio.to_thread(work)
            # GetDC/ReleaseDC must run on the same thread. Serializing close
            # here also protects the DIB when the asyncio caller is cancelled.
            if self._worker is None:
                self._worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="capture")
            return await asyncio.get_running_loop().run_in_executor(self._worker, work)

    @property
    def windows_screenshots(self):
        return sys.platform == "win32"

    async def screenshot(self, mode, monitor=None):
        if not self.windows_screenshots:
            raise RuntimeError("此功能需要 Windows。")
        if mode == "snip":
            import os
            await asyncio.to_thread(os.startfile, "ms-screenclip:")
            return None
        async with self.lock:
            return await asyncio.to_thread(_save_windows_screenshot, monitor)

    async def stop(self):
        async with self.lock:
            worker, self._worker = self._worker, None
            if worker is None:
                self._reset()
                return
            try:
                await asyncio.shield(asyncio.get_running_loop().run_in_executor(worker, self._reset))
            finally:
                worker.shutdown(wait=True)

    def _reset(self):
        self._last_signature = None
        if self._win_capture is not None:
            capture = self._win_capture
            self._win_capture = None
            capture.close()


def _windows_grab(monitor):
    user = ctypes.windll.user32
    if hasattr(user, "SetThreadDpiAwarenessContext"):
        user.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    return ImageGrab.grab(bbox=monitor.bounds if monitor else None,
                          all_screens=monitor is not None, include_layered_windows=True)


def _screenshots_folder():
    import uuid

    # FOLDERID_Screenshots honors redirected Pictures folders, including OneDrive.
    identifier = (ctypes.c_ubyte * 16).from_buffer_copy(
        uuid.UUID("b7bede81-df94-4682-a7d8-57a52620b86f").bytes_le)
    value = ctypes.c_wchar_p()
    shell = ctypes.WinDLL("shell32")
    shell.SHGetKnownFolderPath.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.POINTER(ctypes.c_wchar_p),
    ]
    free = ctypes.WinDLL("ole32").CoTaskMemFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = None
    try:
        if shell.SHGetKnownFolderPath(ctypes.byref(identifier), 0x4000, None, ctypes.byref(value)) == 0 and value.value:
            return Path(value.value)
    finally:
        if value:
            free(ctypes.cast(value, ctypes.c_void_p))
    return Path.home() / "Pictures" / "Screenshots"


def _save_windows_screenshot(monitor):
    directory = _screenshots_folder()
    directory.mkdir(parents=True, exist_ok=True)
    name = datetime.now().strftime("Uniway_%Y-%m-%d_%H-%M-%S_%f.png")
    path = directory / name
    with _windows_grab(monitor) as image, path.open("xb") as output:
        try:
            image.save(output, "PNG")
        except (OSError, ValueError):
            output.close()
            path.unlink(missing_ok=True)
            raise
    return name
