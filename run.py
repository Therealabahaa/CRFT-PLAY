#!/usr/bin/env python3
"""Run crft Play from source.

    python run.py            desktop app (Electron), same as start.bat
    python run.py --server   server only, open http://localhost:3000 in a browser

Installs node_modules first if they are missing.
"""
import argparse
import ctypes
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
IS_WIN = os.name == "nt"
MODULES = ROOT / "node_modules"
ELECTRON = MODULES / "electron" / "dist" / ("electron.exe" if IS_WIN else "electron")


def need(tool):
    path = shutil.which(tool)
    if not path:
        sys.exit(f"'{tool}' was not found. Install Node.js from https://nodejs.org and try again.")
    return path


def port_in_use(port=3000):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def fail(msg):
    print("\n" + msg)
    try:
        input("\nPress Enter to close...")  # keep the window open when run.py is double-clicked
    except (EOFError, KeyboardInterrupt):
        pass
    sys.exit(1)


ALREADY_RUNNING = (
    "Port 3000 is already in use. Server mode could not start on that port."
)


def ensure_deps(desktop):
    packages = ["express", "exceljs"] + (["electron"] if desktop else [])
    if any(not (MODULES / name / "package.json").is_file() for name in packages):
        print("Installing dependencies...", flush=True)
        subprocess.run([need("npm"), "install"], cwd=ROOT, check=True)
    if desktop and not ELECTRON.is_file():
        print("Finishing the Electron installation...", flush=True)
        subprocess.run([need("npm"), "rebuild", "electron"], cwd=ROOT, check=True)
        if not ELECTRON.is_file():
            fail("Electron installation finished without the desktop executable. Check the npm output above.")


def owns_launcher_console():
    # Explorer can give a double-clicked .py its own console. A terminal shared
    # with a shell should keep the normal foreground process and its output.
    processes = (ctypes.c_ulong * 2)()
    return IS_WIN and ctypes.windll.kernel32.GetConsoleProcessList(processes, 2) == 1


def main():
    parser = argparse.ArgumentParser(description="Run crft Play from source.")
    parser.add_argument("--server", action="store_true", help="run the server only (browser mode)")
    args = parser.parse_args()

    os.chdir(ROOT)
    env = os.environ.copy()
    env.pop("ELECTRON_RUN_AS_NODE", None)  # would make Electron start as plain Node

    try:
        ensure_deps(desktop=not args.server)
    except (OSError, subprocess.CalledProcessError) as exc:
        fail(f"Could not prepare crft Play: {exc}")

    if args.server:
        if port_in_use():
            fail(ALREADY_RUNNING)
        cmd = [need("node"), "--disable-warning=ExperimentalWarning", "server.js"]
    else:
        cmd = [str(ELECTRON), "."]

    print("Opening crft Play..." if not args.server else "Starting server on http://127.0.0.1:3000 ...", flush=True)
    started = time.time()
    try:
        if not args.server and owns_launcher_console():
            subprocess.Popen(cmd, cwd=ROOT, env=env, creationflags=subprocess.CREATE_NO_WINDOW,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
        code = subprocess.run(cmd, cwd=ROOT, env=env).returncode
    except OSError as exc:
        fail(f"Could not launch crft Play: {exc}")
    except KeyboardInterrupt:
        return
    if code != 0 and time.time() - started < 5:
        fail(f"crft Play stopped right away (exit code {code}). See the messages above.")
    sys.exit(code)


if __name__ == "__main__":
    main()
