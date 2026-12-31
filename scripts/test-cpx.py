"""Offline CPX adapter checks. Run with python3 scripts/test-cpx.py after installing CPX."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

src = Path(__file__).resolve().parents[1] / "crates/alwayson/src/cpx"
# Compile with the normal CPX dependencies, without sending a real account request.
prep = subprocess.run([sys.executable, "-I", "-c", (src/"bootstrap.py").read_text(), "run"],
                      input=json.dumps((src/"bridge.rs").read_text())+"\n", text=True,
                      capture_output=True, check=True)
assert '"ready":true' in prep.stdout
adapter = Path.home()/".cache/alwayson/cpx/target/debug/alwayson-cpx"

with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp)
    proxy = home / "cliproxyapi"
    pool = proxy / "auth-codex-pool"
    pool.mkdir(parents=True)
    (proxy/"config.yaml").write_text("port: 1\n")
    (proxy/"version.txt").write_text("8.1.31")
    fixture = proxy/"cli-proxy-api"
    fixture.write_text("""#!/bin/sh
echo 'https://auth.openai.com/codex/device'
echo 'Codex device code: FAKE-CODE'
cp "$HOME/response.json" auth/result.json
""")
    fixture.chmod(0o700)
    env = dict(HOME=tmp,PATH="/usr/bin:/bin", CPX_BIN=str(fixture))
    def run(action, **args):
        proc = subprocess.Popen([adapter], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        assert json.loads(proc.stdout.readline()) == {"ready":True}
        print(json.dumps(dict(action=action, **args)),file=proc.stdin,flush=True)
        for line in proc.stdout:
            assert all(key not in line for key in ["fixture-private","access_token","refresh_token","account_id"])
            frame = json.loads(line)
        assert proc.wait(timeout=3)==0
        return frame

    def response(email,identity):
        (home/"response.json").write_text(json.dumps(dict(type="codex",account_id=identity,email=email,
            access_token="fixture-private",refresh_token="fixture-private")))
    email="example@example.test"
    response(email,"one")
    assert 'result' in run('login',mode='test',email=email)
    assert not list(pool.glob('*.json'))
    assert 'result' in run('login',mode='local_device')
    account=run('check')['result']['accounts'][0]
    assert account['local']
    handle=account['id']
    assert 'error' in run('priority',account="stale",delta=10)
    assert 'result' in run('priority',account=handle,delta=10)
    slot=next(pool.glob('*.json'))
    before=slot.read_bytes()
    for address,identity in [(email,"two"),("other@example.test","one")]:
        response(address,identity)
        assert 'error' in run('login',mode='device',account=handle,email=email)
        assert slot.read_bytes()==before
    response(email,"one")
    assert 'result' in run('login',mode='device',account=handle,email=email)
    after=json.loads(slot.read_bytes())
    assert after['cpx_local_only'] and after['priority']==account['priority']+10
    assert 'result' in run('toggle',account=handle,disabled=False)
    assert 'error' in run('toggle',account=handle,disabled=False)
    assert 'error' in run('login',mode='device',account=handle,email=email)
    assert 'result' in run('settings',retry=False)
    assert run('check')['result']['retry'] is False
    assert 'error' in run('pair',public_key='invalid')
    assert 'error' in run('delete',email=email,confirm='wrong')
    assert 'error' in run('add',email=email,password='fake',seed='short')
    print("CPX adapter fixture checks passed")
