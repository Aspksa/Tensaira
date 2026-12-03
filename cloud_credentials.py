"""Store the Cloud.ru key with DPAPI for the current Windows user."""
import ctypes
import os
from pathlib import Path
import tempfile
import threading

import cloudru


def windows_protection(value, decrypt=False):
    """Call native current-user DPAPI; never fall back to a plaintext file."""
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD),
                    ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    in_buffer = (ctypes.c_ubyte * len(value)).from_buffer_copy(value)
    source = Blob(len(value), in_buffer)
    result = Blob()
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    local_free = kernel32.LocalFree
    local_free.argtypes = [ctypes.c_void_p]
    local_free.restype = ctypes.c_void_p
    blob = ctypes.POINTER(Blob)
    shared = [blob, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, blob]
    if decrypt:
        operation = crypt32.CryptUnprotectData
        operation.argtypes = [blob, ctypes.c_void_p, *shared]
        description = None
    else:
        operation = crypt32.CryptProtectData
        operation.argtypes = [blob, wintypes.LPCWSTR, *shared]
        description = "Tensaira Cloud.ru"
    operation.restype = wintypes.BOOL
    try:
        # UI forbidden, never use CRYPTPROTECT_LOCAL_MACHINE.
        if not operation(ctypes.byref(source), description, None, None, None, 1, ctypes.byref(result)):
            raise OSError("Windows DPAPI could not process the Cloud.ru key.")
        return ctypes.string_at(result.pbData, result.cbData)
    finally:
        ctypes.memset(ctypes.addressof(in_buffer), 0, len(value))
        if result.pbData:
            if decrypt:
                ctypes.memset(result.pbData, 0, result.cbData)
            local_free(result.pbData)


def valid_key(value):
    return isinstance(value, str) and 1 <= len(value) <= 1024 and all(33 <= ord(c) <= 126 for c in value)


class KeyStore:
    def __init__(self, path: Path):
        self.path = path
        self.storage = "windows" if os.name == "nt" else "session"
        self.source = "none"
        self.warning = None
        self.lock = threading.Lock()

    def load(self):
        if cloudru.configured():
            self.source = "env"
            return
        if self.storage != "windows":
            return
        try:
            with self.path.open("rb") as file:
                encrypted = file.read(32769)
            if not 0 < len(encrypted) <= 32768:
                raise ValueError()
            value = windows_protection(encrypted, decrypt=True).decode("ascii")
            if not valid_key(value):
                raise ValueError()
            cloudru.set_runtime_key(value)
            self.source = "windows"
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            self.warning = "Сохранённый ключ не читается. Введите его заново под текущей учётной записью Windows."

    def state(self):
        with self.lock:
            return dict(configured=cloudru.configured(), storage=self.storage,
                        key_source=self.source, key_warning=self.warning)

    def save(self, value):
        if not valid_key(value):
            raise ValueError("Введите Key Secret целиком, без пробелов или переносов строк.")
        with self.lock:
            if self.storage == "windows":
                protected = windows_protection(value.encode("ascii"))
                tmp = None
                try:
                    handle, tmp = tempfile.mkstemp(prefix=".cloudru-", dir=self.path.parent)
                    with os.fdopen(handle, "wb") as file:
                        file.write(protected)
                        file.flush()
                        os.fsync(file.fileno())
                    os.replace(tmp, self.path)
                finally:
                    if tmp is not None:
                        Path(tmp).unlink(missing_ok=True)
            cloudru.set_runtime_key(value)
            self.source = self.storage
            self.warning = None

    def forget(self):
        with self.lock:
            if self.storage == "windows":
                self.path.unlink(missing_ok=True)
            cloudru.set_runtime_key("")
            self.source = "none"
            self.warning = None
