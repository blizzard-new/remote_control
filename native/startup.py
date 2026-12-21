"""Read-only checks for sign-in startup and the optional Windows login provider."""
import ctypes
import ntpath
import subprocess
import sys


RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
NAME = "UniwayRemote"
SERVICE = "chromoting"


def sign_in_command(executable):
    return subprocess.list2cmdline([executable, "--background"])


def _service_running():
    """Query the local Service Control Manager without changing service configuration."""
    scm = ctypes.WinDLL("advapi32", use_last_error=True)
    for name, result, args in (
        ("OpenSCManagerW", ctypes.c_void_p, (ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint32)),
        ("OpenServiceW", ctypes.c_void_p, (ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint32)),
        ("QueryServiceStatus", ctypes.c_int, (ctypes.c_void_p, ctypes.c_void_p)),
        ("CloseServiceHandle", ctypes.c_int, (ctypes.c_void_p,)),
    ):
        func = getattr(scm, name)
        func.restype, func.argtypes = result, args
    manager = scm.OpenSCManagerW(None, None, 1)  # SC_MANAGER_CONNECT
    if not manager:
        return None
    try:
        service = scm.OpenServiceW(manager, SERVICE, 4)  # SERVICE_QUERY_STATUS
        if not service:
            return None
        try:
            status = (ctypes.c_uint32 * 7)()  # SERVICE_STATUS
            if scm.QueryServiceStatus(service, status):
                return status[1] == 4  # SERVICE_RUNNING
            return None
        finally:
            scm.CloseServiceHandle(service)
    finally:
        scm.CloseServiceHandle(manager)


def _read(root, path, name):
    import winreg
    with winreg.OpenKey(root, path) as key:
        return winreg.QueryValueEx(key, name)[0]


def _sign_in(registry, executable):
    try:
        command = _read(registry.HKEY_CURRENT_USER, RUN_KEY, NAME)
        if not isinstance(command, str) or ntpath.normcase(command) not in {
            ntpath.normcase(sign_in_command(executable)), ntpath.normcase(f'"{executable}" --background')
        }:
            return "missing"
    except FileNotFoundError:
        return "missing"
    except OSError:
        return "unknown"
    # A Run entry can remain registered after the owner disables it in Task Manager.
    try:
        approved = _read(registry.HKEY_CURRENT_USER,
                         r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run", NAME)
        if isinstance(approved, bytes) and approved[:1] in (b"\x03", b"\x07"):
            return "disabled"
    except FileNotFoundError:
        pass
    except OSError:
        return "unknown"
    return "registered"


def _provider(registry):
    try:
        start = _read(registry.HKEY_LOCAL_MACHINE, "SYSTEM\\CurrentControlSet\\Services\\" + SERVICE, "Start")
        if start != 2:  # SERVICE_AUTO_START
            return "manual"
        running = _service_running()
        if running is not None:
            return "running" if running else "stopped"
    except FileNotFoundError:
        return "missing"
    except OSError:
        pass
    return "unknown"


def windows_status():
    import winreg
    startup = _sign_in(winreg, sys.executable) if getattr(sys, "frozen", False) else "development"
    return {"signIn": startup, "loginService": _provider(winreg)}
