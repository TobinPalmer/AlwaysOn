"""Build a small noninteractive adapter against the installed private CPX checkout."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys

home = Path.home()
os.environ["PATH"] = os.pathsep.join([str(home / ".cargo/bin"), str(home / ".local/bin"),
                                    "/opt/homebrew/bin", "/usr/local/bin", os.environ.get("PATH", "")])
exe = Path(os.environ.get("ALWAYSON_CPX", home / ".local/bin/cliproxy-hub")).resolve()
root = exe.parent.parent.parent
available = exe.is_file() and (root / "src/swap/oauth.rs").is_file()
if sys.argv[1] == "status":
    print(json.dumps({"available": available, "linux": sys.platform.startswith("linux")}))
    sys.exit()
if not available:
    sys.exit(1)

# Only the agent supplies the adapter. No network, no changes to CPX, no
# credential files in the build directory. Read the user's request after exec.
source = json.loads(sys.stdin.buffer.readline())
os.umask(0o077)
cache = home / ".cache/alwayson/cpx"
cache.mkdir(parents=True, exist_ok=True)
with (cache / "lock").open("a") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    files = ["Cargo.lock", "Cargo.toml", "src/proxy.rs", "src/updater.rs", "src/settings.rs",
             "scripts/vault.py", "scripts/headless_login.py", "scripts/manual_login.py",
             "src/swap/calling_codes.tsv"] + ["src/swap/" + mod + ".rs" for mod in
             ["oauth", "phone", "pool", "vault"]]
    binary = cache / "target/debug/alwayson-cpx"
    dirty = not binary.is_file() or (cache / "building").exists()
    (cache / "building").touch()
    for name in files + ["src/bin/alwayson-cpx.rs"]:
        dest = cache / name
        data = source.encode() if name.startswith("src/bin/") else (root / name).read_bytes()
        if not dest.is_file() or dest.read_bytes() != data:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            dirty = True
    if dirty:
        print(json.dumps({"progress":"Preparing the CPX integration on this computer…"}), flush=True)
        subprocess.run(["cargo", "build", "--locked", "--offline", "--bin", "alwayson-cpx"],
                       cwd=cache, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       env=dict(os.environ, CARGO_TARGET_DIR=str(cache / "target"),
                                CARGO_PROFILE_DEV_DEBUG="0", CARGO_INCREMENTAL="0"), check=True)
    (cache / "building").unlink()
os.chdir(home)
os.environ["CPX_BIN"] = str(exe)
os.execv(binary, [str(binary)])
