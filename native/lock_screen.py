"""Optional local TightVNC client for the current user's locked console.

The vendor's separately installed Windows service owns the Windows desktop.
No arbitrary endpoints, raw protocol forwarding or Windows credentials.
"""
import asyncio
from base64 import b64encode
from collections import deque
from contextlib import asynccontextmanager
import ctypes
import hashlib
import io
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
from time import monotonic

from . import session, startup
from .updates import DesktopUpdates, Release


MSI = "tightvnc-2.8.91-gpl-setup-64bit.msi"
PACKAGE = Release("2.8.91", "https://www.tightvnc.com/download/2.8.91/" + MSI,
                  "1e62d0c6a61ea0cbe8427c1ed4a926e84c53b0da85bf97056bd2261a88ac8bf8", 2465792)
OPTIONS = {"AllowLoopback": 1, "LoopbackOnly": 1, "AcceptHttpConnections": 0,
           "EnableFileTransfers": 0, "RunControlInterface": 1, "RfbPort": 5900,
           "BlockRemoteInput": 0}
KEYS = {"Space": 32, "Enter": 0xff0d, "Backspace": 0xff08, **{str(n): ord(str(n)) for n in range(10)}}


def open_setup():
    """Open the vendor's full interactive wizard. Let the owner set its passwords."""
    import winreg
    if startup._provider(winreg) != "missing":
        raise ValueError("已偵測到服務，請檢查現有設定。")
    path = DesktopUpdates(MSI).download(PACKAGE)
    try:
        exe = Path(os.environ["SystemRoot"]) / "System32" / "msiexec.exe"
        args = [str(exe), "/i", str(path), "ADDLOCAL=Server", "REGISTER_AS_SERVICE=1",
                "ADD_FIREWALL_EXCEPTION=", "ALLOW_SAS=", "ASSOCIATE_VNC_EXTENSION="]
        for name, value in OPTIONS.items():
            args.extend(["SET_" + name.upper() + "=1", "VALUE_OF_" + name.upper() + "=" + str(value)])
        result = subprocess.run(args, cwd=exe.parent)
        if result.returncode not in (0, 3010):
            raise ValueError("安裝已取消或未完成。")
    finally:
        shutil.rmtree(path.parent, ignore_errors=True)


def configured():
    # The live binding matters even when service registry settings are
    # inaccessible to an unelevated user. Never accept a wildcard listener.
    import psutil
    try:
        service = psutil.win_service_get(startup.SERVICE)
        if service.status() != "running" or not (pid := service.pid()):
            return False
        listeners = {c.laddr for c in psutil.net_connections(kind="tcp")
                     if c.pid == pid and c.status == psutil.CONN_LISTEN}
        return ("127.0.0.1", 5900) in listeners and all(
            address in ("127.0.0.1", "::1") and port != 5800 for address, port in listeners)
    except (psutil.Error, OSError):
        return False


def is_locked_console():
    # A disconnected session or another user's console must never be shared.
    kernel = ctypes.WinDLL("kernel32")
    user = ctypes.c_uint32()
    if not kernel.ProcessIdToSessionId(os.getpid(), ctypes.byref(user)):
        return False
    return user.value == kernel.WTSGetActiveConsoleSessionId() and session._windows_locked() is True


def target(pair):
    identity = "\0".join(pair[k] for k in ("address", "listen", "dial"))
    return "UniwayRemote/LocalDisplay/" + hashlib.sha256(identity.encode()).hexdigest()


def credential(pair, action="read", password=None):
    """User-scoped Credential Manager entry for an independent service secret."""
    import pywintypes
    import win32cred as cred
    name = target(pair)
    try:
        if action == "delete":
            cred.CredDelete(name, cred.CRED_TYPE_GENERIC, 0)
        elif action == "save":
            cred.CredWrite({"Type": cred.CRED_TYPE_GENERIC, "TargetName": name,
                            "UserName": "TightVNC (loopback)", "CredentialBlob": password,
                            "Persist": cred.CRED_PERSIST_LOCAL_MACHINE}, 0)
        else:
            # PyWin32 writes Unicode and returns the underlying UTF-16LE blob.
            blob = cred.CredRead(name, cred.CRED_TYPE_GENERIC, 0)["CredentialBlob"]
            return blob if isinstance(blob, str) else blob.decode("utf-16-le")
    except pywintypes.error as error:
        if error.winerror != 1168:  # ERROR_NOT_FOUND
            raise OSError("Windows 認證管理員無法使用。") from None
    return None


def service_owns_connection(local_port):
    """Check the server side of this exact established TCP connection."""
    import psutil
    pid = psutil.win_service_get(startup.SERVICE).pid()
    return bool(pid and any(
        c.pid == pid and c.laddr == ("127.0.0.1", 5900) and c.raddr == ("127.0.0.1", local_port)
        for c in psutil.net_connections(kind="tcp4")
    ))


@asynccontextmanager
async def display(password):
    from .rfb_display import DisplayClient
    async with asyncio.timeout(8):
        if not await asyncio.to_thread(configured):
            raise PermissionError("Local service unavailable")
        reader, writer = await asyncio.open_connection("127.0.0.1", 5900)
    try:
        async with asyncio.timeout(8):
            if not await asyncio.to_thread(service_owns_connection, writer.get_extra_info("sockname")[1]):
                raise PermissionError("Unexpected local service")
            client = DisplayClient(reader, writer, password)
            await client.ready()
        yield client
    finally:
        writer.close()


def jpeg(image):
    image.thumbnail((1440, 960))
    for quality in (85, 70, 55):
        data = io.BytesIO()
        image.save(data, format="JPEG", quality=quality)
        if data.tell() <= 230000:
            return b64encode(data.getvalue()).decode("ascii")
        image.thumbnail((image.width * 3 // 4, image.height * 3 // 4))
    raise ValueError("Oversized image")


async def frames(client):
    async with asyncio.timeout(12):
        image = await client.frame(False)
    while True:
        yield await asyncio.to_thread(jpeg, image)
        await asyncio.sleep(.16)
        image = await client.frame(True)


class LockedDisplay:
    def __init__(self, pair, active, publish):
        self.pair, self.active, self.publish = pair, active, publish
        self.client = None
        self.event_times = deque()
        self.task = asyncio.create_task(self.run())

    def close(self):
        self.client = None
        self.task.cancel()

    def valid(self):
        return self.active() and is_locked_console()

    async def run(self):
        try:
            password = await asyncio.to_thread(credential, self.pair)
            if not password or not self.valid():
                return
            async with asyncio.timeout(300), display(password) as client:
                async for frame in frames(client):
                    if not self.valid():
                        return
                    self.client = client
                    await self.publish(frame)
        except Exception:
            # Never log protocol payloads, secrets or keyboard events.
            pass
        finally:
            self.client = None
            if self.active():
                await self.publish(None)

    def gesture(self, event):
        client = self.client
        now = monotonic()
        if not client or not self.valid() or not isinstance(event, dict):
            return
        # Network jitter can deliver several real taps at once.
        while self.event_times and self.event_times[0] < now - 1:
            self.event_times.popleft()
        if len(self.event_times) >= 20:
            return
        self.event_times.append(now)
        key = event.get("key")
        if isinstance(key, str) and key in KEYS:
            client.keyEvent(KEYS[key], True)
            client.keyEvent(KEYS[key], False)
        elif event.get("tap") is True:
            x, y = event.get("x"), event.get("y")
            if all(type(v) in (float, int) and 0 <= v <= 1 and math.isfinite(v) for v in (x, y)):
                px, py = round(x * (client.width - 1)), round(y * (client.height - 1))
                client.pointerEvent(px, py, 1)
                client.pointerEvent(px, py, 0)


async def authorize(pair, password, allowed):
    if not isinstance(password, str) or not re.fullmatch(r"[!-~]{8}", password) or password.isdigit():
        raise ValueError("請使用 8 個半形英數或符號組成的元件專用密碼，勿輸入 Windows PIN。")
    try:
        async with display(password):
            if not allowed():
                raise PermissionError()
            credential(pair, "save", password)
    except Exception:
        raise ValueError("無法驗證元件，請確認本機服務、控制密碼與連線限制。") from None
