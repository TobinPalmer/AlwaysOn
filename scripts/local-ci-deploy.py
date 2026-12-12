#!/usr/bin/env python3
"""Install a Windows release and restore the previous agent if verification fails."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import tomllib
import urllib.error
import urllib.request
import uuid


def main() -> None:
    release, index, data = map(Path, sys.argv[1:])
    executable = data / "bin" / "alwayson.exe"
    config = tomllib.loads((data / "config.toml").read_text())
    base = f"http://127.0.0.1:{config.get('port', 7777)}"

    def get(path: str) -> bytes:
        with urllib.request.urlopen(base + path, timeout=2) as response:
            return response.read()

    def health():
        try:
            return json.loads(get("/api/v1/health"))
        except (OSError, ValueError):
            return None

    def wait_for(predicate, seconds: int):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            result = predicate()
            if result:
                return result
            time.sleep(0.3)
        raise RuntimeError("Timed out waiting for the Windows agent")

    def task(action: str):
        subprocess.run(["schtasks.exe", action, "/TN", "AlwaysOn"], check=True, capture_output=True, timeout=15)

    previous = health()
    if not previous or previous.get("platform") != "windows":
        raise RuntimeError("The installed Windows agent is not responding")
    match = re.search(rb'/assets/index-[^" ]+\.js', index.read_bytes())
    if not match:
        raise RuntimeError("Could not find the web bundle in the release")
    version = (index.parent / "build-version.txt").read_text().strip()
    if not version:
        raise RuntimeError("Could not find the release build version")

    candidate = executable.with_name(f"alwayson.candidate-{uuid.uuid4().hex}.exe")
    backup = executable.with_name("alwayson.local-ci-previous.exe")
    shutil.copy2(release, candidate)
    with release.open("rb") as source, candidate.open("rb") as target:
        if hashlib.file_digest(source, "sha256").digest() != hashlib.file_digest(target, "sha256").digest():
            candidate.unlink(missing_ok=True)
            raise RuntimeError("Release copy verification failed")

    moved = False
    stopped = False
    try:
        task("/End")
        stopped = True
        wait_for(lambda: health() is None, 20)
        os.replace(executable, backup)
        moved = True
        os.replace(candidate, executable)
        task("/Run")
        current = wait_for(health, 30)
        if current.get("machine_id") != previous.get("machine_id") or current.get("version") != version or match.group() not in get("/"):
            raise RuntimeError("The agent did not serve the expected web bundle")
    except BaseException:
        if moved:
            subprocess.run(["schtasks.exe", "/End", "/TN", "AlwaysOn"], capture_output=True, timeout=15)
            wait_for(lambda: health() is None, 20)
            os.replace(backup, executable)
        if stopped:
            task("/Run")
            wait_for(health, 30)
        raise
    finally:
        candidate.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
