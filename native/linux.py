"""Linux desktop session checks and native launching."""
import os
import subprocess
import sys


class X11SessionError(RuntimeError):
    def __init__(self, reason):
        super().__init__(
            "目前是 Wayland 桌面。請登出，改用 X11（Xorg）登入後重新開啟 Uniway Remote。"
            if reason == "wayland" else
            "程式沒有連到 X11 桌面。請在登入 X11 後，從電腦的應用程式選單開啟 Uniway Remote。"
        )
        self.reason = reason


def require_x11_display():
    if os.environ.get("XDG_SESSION_TYPE") == "wayland" or os.environ.get("WAYLAND_DISPLAY"):
        raise X11SessionError("wayland")
    display = os.environ.get("DISPLAY")
    if not display:
        raise X11SessionError("no-x11-display")
    return display


def desktop_env():
    env = os.environ.copy()
    if getattr(sys, "frozen", False):
        original = env.pop("LD_LIBRARY_PATH_ORIG", None)
        if original is None:
            env.pop("LD_LIBRARY_PATH", None)
        else:
            env["LD_LIBRARY_PATH"] = original
    return env


def open_desktop_file(path):
    subprocess.Popen(["xdg-open", str(path)], env=desktop_env(), start_new_session=True)
