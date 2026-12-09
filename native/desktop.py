"""Native capabilities for a host with one physical desktop display."""

import sys
from .linux import X11SessionError


def _number(value, lower, upper):
    # Bounds also reject NaN and infinity. A JSON boolean is not a coordinate.
    return type(value) in (int, float) and lower <= value <= upper


def validate_event(event):
    if not isinstance(event, dict):
        raise ValueError("輸入事件格式錯誤")
    kind = event.get("kind")
    if kind not in ("move", "button", "wheel", "key", "release", "text", "paste", "copy", "paste-remote", "clipboard-set"):
        raise ValueError("不支援的輸入事件")
    if kind == "text":
        value = event.get("text")
        if not isinstance(value, str) or not 0 < len(value) <= 256 or any(ord(c)<32 or 0xd800<=ord(c)<=0xdfff for c in value):
            raise ValueError("文字輸入無效")
    if kind in ("paste", "clipboard-set"):
        value = event.get("text")
        if not isinstance(value, str) or not 0 < len(value) <= 8192 or any(
            ord(c) < 32 and c not in "\t\r\n" or 0xd800 <= ord(c) <= 0xdfff for c in value
        ):
            raise ValueError("請貼上 1 至 8192 個字元的純文字。")
    if kind == "move" or "x" in event or "y" in event:
        if kind not in ("move", "button", "wheel") or not all(_number(event.get(axis), 0, 1) for axis in ("x", "y")):
            raise ValueError("游標超出分享畫面")
    if kind in ("key", "button") and type(event.get("down")) is not bool:
        raise ValueError("缺少按下或放開的狀態")
    if kind == "button" and (type(event.get("button")) is not int or event["button"] not in (0, 1, 2)):
        raise ValueError("不支援的滑鼠按鈕")
    if kind == "key" and (not isinstance(event.get("code"), str) or not 1 <= len(event["code"]) <= 32):
        raise ValueError("鍵盤代碼錯誤")
    if kind == "wheel" and not all(_number(event.get(axis), -8192, 8192) for axis in ("dx", "dy")):
        raise ValueError("捲動幅度超出範圍")


class Desktop:
    def __init__(self, *, primary_only=False):
        self._backend = None
        self._failure = ""
        self.x11_session_issue = None
        try:
            if sys.platform == "win32":
                from .windows import WindowsBackend
                self._backend = WindowsBackend(primary_only=primary_only)
            elif sys.platform == "darwin":
                from .macos import MacBackend
                self._backend = MacBackend(primary_only=primary_only)
            elif sys.platform.startswith("linux"):
                from .x11 import X11Backend
                self._backend = X11Backend(extended=primary_only)
        except X11SessionError as exc:
            self.x11_session_issue = exc.reason
            self._failure = str(exc)
        except (AttributeError, ImportError, OSError, RuntimeError) as exc:
            # Video sharing still works without a usable native desktop.
            self._failure = str(exc)

    @property
    def capabilities(self):
        hint = getattr(self, "_failure", "")
        reason = "unavailable"
        try:
            width, height = self._backend.geometry() if self._backend else (0, 0)
        except (RuntimeError, OSError) as exc:
            width, height = 0, 0
            hint = str(exc)
            if isinstance(exc, PermissionError):
                reason = "access"
        result = {
            "control": width > 0 and height > 0,
            "copy": hasattr(self._backend, "clipboard_revision"),
            "paste": hasattr(self._backend, "copy_text"),
            "keyboard": hasattr(self._backend,"editable_focus"),
            "privacy": width > 0 and height > 0 and bool(getattr(self._backend, "privacy_supported", False)),
            "width": width,
            "height": height,
        }
        if hint and not result["control"]:
            result["controlHint"] = hint
            result["controlReason"] = reason
        return result

    def mac_permissions(self):
        if not hasattr(self._backend, "permissions"):
            raise RuntimeError(self._failure or "無法載入 Mac 的鍵鼠輸入服務。")
        return self._backend.permissions()

    def editable_focus(self):
        probe = getattr(self._backend, "editable_focus", None)
        return bool(probe and probe())

    def monitors(self):
        enumerate_monitors = getattr(self._backend, "monitors", None)
        return enumerate_monitors() if enumerate_monitors else []

    def request_control(self):
        if hasattr(self._backend, "request_control"):
            return self._backend.request_control()
        return (getattr(self, "_failure", "") or "此平台無需透過系統提示要求遠端輸入權限。")

    @property
    def privacy_enabled(self):
        return bool(getattr(self._backend, "privacy_enabled", False))

    def clipboard_revision(self):
        return self._backend.clipboard_revision()

    def clipboard_text(self):
        value = self._backend.clipboard_text()
        validate_event({"kind": "paste", "text": value})
        return value

    def copy_text(self, text):
        validate_event({"kind": "clipboard-set", "text": text})
        self._backend.copy_text(text)

    def _control_ready(self):
        if self._backend is None:
            return False
        try:
            width, height = self._backend.geometry()
            return width > 0 and height > 0
        except (RuntimeError, OSError):
            return False

    def apply(self, event, monitor=None):
        validate_event(event)
        if event["kind"] == "release":
            self.release()
            return
        if event["kind"] == "clipboard-set":
            self._backend.copy_text(event["text"])
            return
        if not self._control_ready():
            self.release()
            raise RuntimeError("遠端輸入需要支援的單螢幕桌面")
        if event["kind"] in ("copy", "paste", "paste-remote"):
            modifiers = tuple(getattr(self, "_held_modifiers", ()))
            self.release()
            if event["kind"] == "paste":
                self._backend.copy_text(event["text"])
            key = "KeyC" if event["kind"] == "copy" else "KeyV"
            modifier = "MetaLeft" if sys.platform == "darwin" else "ControlLeft"
            try:
                for code, down in ((modifier, True), (key, True), (key, False), (modifier, False)):
                    self._backend.apply({"kind": "key", "code": code, "down": down})
            finally:
                self.release()
            for code in modifiers:
                self._backend.apply({"kind": "key", "code": code, "down": True})
                self._held_modifiers.add(code)
            return
        if monitor is None:
            self._backend.apply(event)
        else:
            self._backend.apply(event, monitor)

        if event["kind"] == "key" and event["code"] in (
            "ControlLeft", "ControlRight", "MetaLeft", "MetaRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight"
        ):
            if not hasattr(self, "_held_modifiers"):
                self._held_modifiers = set()
            if event["down"]:
                self._held_modifiers.add(event["code"])
            else:
                self._held_modifiers.discard(event["code"])

    def release(self):
        self._held_modifiers = set()
        if self._backend is not None:
            self._backend.release_all()

    def set_privacy(self, enabled):
        if type(enabled) is not bool:
            raise ValueError("隱私模式狀態錯誤")
        if enabled and not self.capabilities["privacy"]:
            raise RuntimeError("此桌面無法啟用隱私模式")
        if getattr(self._backend, "privacy_supported", False):
            self._backend.set_privacy(enabled)
