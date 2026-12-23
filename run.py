r"""Launcher for crft Play: the Electron app in this folder (main.js + server.js).

    python run.py

Does what "Start crft Play.bat" does, from Python: installs the Node packages the
first time, then opens the app window. main.js starts the local server
itself, so nothing else has to be started.

Needs Node.js (for the first-time `npm install`); Python itself needs no
extra packages.

Data: if the "data" folder here has a play.db, that is the data opened.
Otherwise the app uses its own test data in %APPDATA%\PlayStation Cyber\dev-data.

Set CRFT_PLAY_SERVER_ONLY=1 first to run just the server (node server.js)
without the window - handy for opening it in a browser while working on it.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ELECTRON = ROOT / "node_modules" / "electron" / "dist" / (
    "electron.exe" if os.name == "nt" else "electron"
)


def find(tool: str) -> str:
    path = shutil.which(tool)
    if not path:
        sys.exit(
            f"{tool} was not found.\n"
            "Install Node.js from nodejs.org, then run this again."
        )
    return path


def ensure_packages() -> None:
    if ELECTRON.exists():
        return
    print("Installing first-time files, please wait...")
    result = subprocess.run([find("npm"), "install"], cwd=ROOT)
    if result.returncode != 0 or not ELECTRON.exists():
        sys.exit("npm install failed - see the messages above.")


def main() -> None:
    env = os.environ.copy()
    # If this is set (some tools set it), electron.exe behaves like plain
    # node and the window never opens.
    env.pop("ELECTRON_RUN_AS_NODE", None)

    # The shop's data: the "data" folder next to this file when it holds a
    # database (e.g. one copied from the shop PC). Without this, the app run
    # from here uses its own test data in %APPDATA%\PlayStation Cyber\dev-data instead.
    # Setting KUR_DATA yourself first still wins.
    local_data = ROOT / "data"
    if "KUR_DATA" not in env and (local_data / "play.db").exists():
        env["KUR_DATA"] = str(local_data)
    print("Data folder:", env.get("KUR_DATA") or r"%APPDATA%\PlayStation Cyber\dev-data (test data)")

    if os.environ.get("CRFT_PLAY_SERVER_ONLY") == "1":
        print("Starting crft Play server only (Ctrl+C to stop)...")
        cmd = [find("node"), "server.js"]
    else:
        ensure_packages()
        print("Starting crft Play...")
        cmd = [str(ELECTRON), "."]

    try:
        sys.exit(subprocess.run(cmd, cwd=ROOT, env=env).returncode)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
