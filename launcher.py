"""Prepare the matching frontend before starting the local Tensaira server."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

import server

ROOT = Path(__file__).resolve().parent
STAMP = ".tensaira-build.json"
LOCK = ".tensaira-build.lock"
DEP_STAMP = ".tensaira-lock-sha256"


class BuildError(Exception):
    pass


def digest(root, files):
    value = hashlib.sha256()
    for path in sorted(files, key=lambda p: p.relative_to(root).as_posix()):
        name = path.relative_to(root).as_posix().encode("utf-8")
        value.update(len(name).to_bytes(4, "big"))
        value.update(name)
        value.update(file_hash(path))
    return value.hexdigest()


def file_hash(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").digest()


def source_digest(root):
    paths = [root / name for name in ("package.json", "package-lock.json", "index.html", "tsconfig.json")]
    for directory in ("src", "public"):
        paths.extend(p for p in (root / directory).rglob("*") if p.is_file())
    paths.extend(p for p in root.glob("vite.config.*") if p.is_file())
    paths.extend(p for p in root.glob("*.py") if p.is_file())
    return digest(root, paths)


def artifact_digest(dist):
    files = [p for p in dist.rglob("*") if p.is_file() and p != dist / STAMP]
    if not (dist / "index.html").is_file() or not (dist / "assets").is_dir():
        raise BuildError("Frontend output is incomplete (index.html or assets missing).")
    if not any(path.suffix == ".js" for path in files):
        raise BuildError("Frontend output contains no JavaScript bundle.")
    return digest(dist, files)


def is_current(dist, source):
    try:
        stamp = json.loads((dist / STAMP).read_text(encoding="utf-8"))
        return stamp.get("sources") == source and stamp.get("artifacts") == artifact_digest(dist)
    except (OSError, ValueError, AttributeError, BuildError):
        return False


def installed_matches(root):
    """Recognize npm ci dependencies, including a legacy install with no marker."""
    folder = root / "node_modules"
    extension = ".cmd" if os.name == "nt" else ""
    if not all((folder / ".bin" / (name + extension)).is_file() for name in ("tsc", "vite")):
        return False
    try:
        lock_hash = file_hash(root / "package-lock.json").hex()
        marker = folder / DEP_STAMP
        if marker.is_file():
            return marker.read_text(encoding="ascii").strip() == lock_hash
        expected = json.loads((root / "package-lock.json").read_text(encoding="utf-8"))["packages"]
        actual = json.loads((folder / ".package-lock.json").read_text(encoding="utf-8"))["packages"]
        for name, info in expected.items():
            if name and not info.get("optional") and name not in actual:
                return False
        for name, info in actual.items():
            if not name:
                continue
            if name not in expected or any(info.get(k) != expected[name].get(k)
                                           for k in ("version", "resolved", "integrity", "link")):
                return False
        marker.write_text(lock_hash + "\n", encoding="ascii")
        return True
    except (OSError, ValueError, KeyError, TypeError):
        return False


@contextmanager
def prepare_lock(root):
    with (root / LOCK).open("a+b") as lock:
        if os.name == "nt":
            import msvcrt

            def acquire():
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)

            def release():
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            def acquire():
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

            def release():
                fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        deadline = time.monotonic() + 120
        while True:
            try:
                acquire()
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise BuildError("Another Tensaira startup is still preparing the build.") from None
                time.sleep(.25)
        try:
            yield
        finally:
            release()


def npm(root, args, offline=False):
    executable = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not executable:
        raise BuildError("Install Node.js with npm to build the updated interface.")
    # Windows npm is a batch wrapper. All arguments here are fixed or generated
    # ASCII directory names, never user-provided paths or credentials.
    command = [executable, *args]
    if os.name == "nt":
        command = ["npm.cmd", *args]
    env = dict(os.environ)
    env.pop("CLOUDRU_API_KEY", None)
    if offline:
        env["npm_config_offline"] = "true"
    subprocess.run(command, cwd=root, env=env, shell=os.name == "nt", check=True)


def publish(dist, staged, backup):
    had_previous = dist.exists()
    if had_previous:
        dist.rename(backup)
    try:
        staged.rename(dist)
    except OSError:
        if had_previous:
            backup.rename(dist)
        raise
    if had_previous:
        shutil.rmtree(backup, ignore_errors=True)


def prepare(root, running):
    dist = root / "dist"
    with prepare_lock(root):
        fingerprint = source_digest(root)
        if is_current(dist, fingerprint):
            print("Tensaira: interface is current. No rebuild needed.", flush=True)
            return
        if running():
            raise BuildError("Close the running Tensaira server window and start Tensaira.bat again.")
        if not installed_matches(root):
            print("Tensaira: installing locked dependencies (may require internet).", flush=True)
            lock_hash = file_hash(root / "package-lock.json")
            npm(root, ["ci", "--no-audit", "--no-fund"])
            if file_hash(root / "package-lock.json") != lock_hash:
                raise BuildError("Dependencies changed during installation. Start Tensaira.bat again.")
            (root / "node_modules" / DEP_STAMP).write_text(lock_hash.hex() + "\n", encoding="ascii")
        print("Tensaira: rebuilding the updated interface.", flush=True)
        with tempfile.TemporaryDirectory(prefix=".tensaira-build-", dir=root) as temp:
            working = Path(temp)
            staged = working / "frontend"
            npm(root, ["run", "build", "--", "--outDir", staged.relative_to(root).as_posix()], offline=True)
            if source_digest(root) != fingerprint:
                raise BuildError("Sources changed during the build. Start Tensaira.bat again.")
            assets = artifact_digest(staged)
            (staged / STAMP).write_text(json.dumps({"sources": fingerprint, "artifacts": assets}), encoding="utf-8")
            publish(dist, staged, working / "previous")
        print("Tensaira: updated interface is ready.", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--prepare-only", action="store_true")
    parser.add_argument("--cloud", action="store_true")
    options = parser.parse_args()
    if not 1024 <= options.port <= 65516:
        parser.error("port must be 1024-65516")
    try:
        prepare(ROOT, lambda: any(server.own_instance(port) for port in range(options.port, options.port + 20)))
    except (BuildError, OSError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"Tensaira could not start: {exc}\nAn old interface will not be opened.\n")
    if not options.prepare_only:
        server.main(["--port", str(options.port), "--open"] + (["--cloud"] if options.cloud else []))


if __name__ == "__main__":
    main()
