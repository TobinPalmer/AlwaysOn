# Miner (`ao-miner`)

The always-on agent now owns crypto mining. This replaces the manually started Python project in
`~/Documents/Code/Python/temp/crypto` (`miner_app.py` dashboard + `mining_supervisor.py`, the `pearl`
zsh function, `miner_relay.py`) with a Rust module that starts, supervises and reports on BzMiner.

API reference: `docs/API.md` → "Miner (`ao-miner`)". PWA types: `web/src/lib/types/miner.ts`.

## How it works

- **Pearl only.** The BzMiner process uses the GPU and serves its HTTP API on port 4014 by default.
  The agent filters older coin selections and keeps the existing Pearl wallet and pool.
- **Windows**: the agent runs natively and launches BzMiner *inside WSL* through
  `ao_core::cmd::linux_command` (distro from `[wsl]` in config.toml). The BzMiner APIs are polled on
  `localhost` (WSL mirrored networking; set `api_host` if yours differs). **Linux**: native.
  **macOS**: `unavailable`.
- Every process AlwaysOn starts runs with its working directory set to
  `~/.cache/alwayson/miner/<coin>` (Linux side). That marker is how the agent finds *its own* processes:
  stopping sends `SIGTERM`, waits 4 s, then `SIGKILL`s anything still running from that directory — so
  stopping really kills the WSL-side miner, not just `wsl.exe`. The same sweep runs at agent boot to
  clean up orphans (e.g. the agent was killed while mining); if the agent was mining less than 10 min
  before, it resumes (`resume_after_restart`).
- **External sessions**: if a BzMiner AlwaysOn didn't start answers on a coin's port (e.g. you ran
  `pearl` manually), it is shown with `external: true`, monitored, and controlled through its API
  only (start/stop/pause) — never killed.
- **Supervision** (ported from `mining_supervisor.py`): restart with exponential backoff
  (`restart.base_seconds` doubling up to `max_seconds`), restart when the API is unreachable or the
  pool disconnected for `disconnect_seconds`, restart counter resets after `healthy_reset_seconds` of
  healthy mining, hashrate-drop detection. After `limit` crashes a coin is marked `failed` (alert +
  toast) unless the cause looks recoverable (network/pool), in which case it keeps retrying every
  `max_seconds`. `start` clears `failed`.
- **Status** every 3 s on topic `miner` (1 s during transitions), BzMiner output on `miner.log`
  (ANSI stripped, wallet addresses redacted) and `GET /miner/log`.
- **Hardware**: GPU temp/power/fan/clocks/VRAM from BzMiner's device list, the native `nvidia-smi`
  (if on PATH) and the hub's `system` topic (whichever has the value); CPU temperature from BzMiner or
  the `system` topic.
- **Earnings**: prices from CoinGecko (`market_refresh_seconds`), network + account stats from the
  HeroMiners pool API (`pool_refresh_seconds`). Session / today earnings are deltas of the pool's
  balance+paid. Estimated daily USD from hashrate share × block reward; net profit subtracts
  `(miner power + extra_watts) × 24 h × electricity_usd_per_kwh`. New pool payments raise an `alert`
  and a desktop toast.
- **History**: 30 s samples (48 h) in `history-30s.jsonl` and 5 min buckets (40 days) in
  `history-5m.jsonl` under the agent data dir `miner/`; `GET /miner/history?range=`.
- **Mining time**: total seconds persisted in `miner/state.json` (seeded from the Python
  `mining-time.json`).

## Thermal guard

Ported from `mining_thermal.py`:

| Condition | Effect |
|---|---|
| GPU ≥ `gpu_reduce_c` (85 °C) for `sustain_seconds` (15 s) | **reducing**: duty cycle via the BzMiner API — pause/run 4/12 s, escalating to 6/10 s and 8/8 s if it stays hot |
| GPU ≥ `gpu_stop_c` (89 °C) for `sustain_seconds` | **stopped**: GPU miners are killed; `alert` + toast + timeline |
| Below `reduce − resume_margin_c` for `cooldown_seconds` (60 s) | resumes automatically |

Disable the thermal guard with
`[miner.thermal] enabled = false` (not recommended on a laptop).

## Rules (when to mine)

`[miner.rules] enabled = true` turns these on (each unknown input never blocks mining):

- `windows = [{days = ["mon","tue"], start = "22:00", end = "07:00"}]` — only mine inside these local
  time windows (overnight windows wrap; empty = any time).
- `require_idle = true`, `idle_minutes = 10` — only when no keyboard/mouse input (Windows only).
- `require_ac_power = true` — pause on battery.
- `pause_processes = ["eldenring.exe", "cs2"]` — pause while any of these run (games…).
- `gpu_busy_pct = 40` — don't *start* mining while the GPU is that busy without us (it never pauses a
  running GPU miner, whose own load would trip it).
- `resume_delay_seconds = 60` — rules must be satisfied this long before mining resumes.

While a rule holds, desired coins show `paused` with `rules.hold_reason`; own processes are stopped and
started again when allowed.

## CyberGhost on Windows

1. In your CyberGhost account, create a manual OpenVPN configuration for your preferred location and
   download the export. Install OpenVPN Community 2.6 or newer on Windows.
2. In `%LOCALAPPDATA%\AlwaysOn\vpn\cyberghost` (or `%ALWAYSON_HOME%\vpn\cyberghost`), save the
   exported `.ovpn` file as `cyberghost.ovpn`. Keep the exported certificates and key next to it
   under the names the profile references.
3. Create `credentials.txt` there with the manual OpenVPN username on the first line and password
   on the second. Restrict access to this folder to the Windows account that runs AlwaysOn and
   SYSTEM. The agent needs permission to configure Windows network routes.
4. In AlwaysOn, open **VPN**, select **Check Setup**, and connect **CyberGhost**. To do this on each
   mining start, turn on **Connect CyberGhost Before Mining** in **Miner Settings → Mining**.

The start setting is off until enabled. With it on, the Windows agent waits for the OpenVPN
connection, compares the public IPv4 addresses reported from Windows and WSL, and checks
that WSL cannot reach the public internet over IPv6. If preflight fails, Pearl waits and AlwaysOn
retries after 30 seconds.
The same check applies to automatic starts and BzMiner restarts. This setting checks the connection
at launch. It does not monitor the connection continuously. Stopping the miner leaves the VPN connected.

## Configuration

`[miner]` in the agent's `config.toml` (also `GET/PUT /api/v1/miner/config`):

```toml
[miner]
enabled = true
bzminer_path = "/home/tobin/.local/bin/bzminer"   # Linux path (inside WSL on Windows)
api_host = "127.0.0.1"
auto_start = false              # start Pearl when the agent boots
cyberghost_on_start = false     # Windows: require CyberGhost and verify WSL before launch
resume_after_restart = true     # resume if the agent restarted while mining
default_coins = ["prl"]
electricity_usd_per_kwh = 0.0
extra_watts = 0.0
pool_refresh_seconds = 90
market_refresh_seconds = 600
notify_desktop = true
# on_start_action = { id = "fans.set_mode", args = { mode = "turbo" } }
# on_stop_action  = { id = "fans.set_mode", args = { mode = "balanced" } }

[miner.coins.prl]
enabled = true
wallet = "…"                    # never commit this
pool = "stratum+tcp://us.pearl.herominers.com:1200"
api_port = 4014
worker = "alwayson"
gpu_intensity = 0               # 0 = BzMiner default
extra_args = []

[miner.thermal]
gpu_reduce_c = 85
gpu_stop_c = 89
sustain_seconds = 15
cooldown_seconds = 60

[miner.restart]
limit = 5
base_seconds = 5
max_seconds = 180

[miner.legacy]
dir = "~/Documents/Code/Python/temp/crypto"
imported = true
```

## Migration from the Python project

1. **Automatic import** — on first start the agent reads (through WSL on Windows, at runtime only)
   `mining.local.json` (wallets, pools, API ports, intensity, CPU threads, thermal limits, restart
   policy, electricity price, enabled coins), `.mining-state/mining-time.json` (total mining time) and
   `.mining-state/performance.jsonl{,.1}` (hashrate/temperature/power history), writes them to `[miner]`
   and sets `legacy.imported = true`. If WSL wasn't reachable it retries on the next boot. Re-run any
   time with `POST /api/v1/miner/import-legacy {"force": true}`.
2. **Stop using the old launchers**: don't run `pearl`, `miner_app.py`, `mining_supervisor.py` or
   `miner_relay.py` any more (you can delete the `pearl` function from `~/.zshrc`). They use the same
   API ports; if one is still running the agent shows it as `external` and won't start its own miner on
   that port until you stop it (`POST /api/v1/miner/stop` stops it through its API).
3. **Phone access**: the old Vercel relay (`miner_relay.py`) is unnecessary — the PWA talks to the
   agent directly.
4. **Zebar widget** (`~/.glzr/zebar/sketchybar-windows/miner-control.ps1`): point it at the agent.
   `GET /api/v1/miner/compat/status` returns the old `/api/status` shape (state, uptime_s,
   total_mining_seconds, earnings.session/lifetime/unpaid `{prl, usd}`, gpu `{gpu_c, gpu_w, …}`, coins
   `[{ticker, state, hashrate, accepted, rejected, connected}]`, can_start, can_stop), and
   `POST /api/v1/miner/compat/start|stop` return `{ok, message?}`. These are under `/api/v1`, so they
   need the agent token as `Authorization: Bearer <token>` instead of the old `X-Miner-Token`:

   ```powershell
   $base = "http://localhost:7777/api/v1/miner"
   $headers = @{ Authorization = "Bearer $env:ALWAYSON_TOKEN" }
   $status = Invoke-RestMethod "$base/compat/status" -Headers $headers -TimeoutSec 3
   # start / stop
   Invoke-RestMethod "$base/compat/start" -Method Post -Headers $headers
   ```

   The full status (`GET /api/v1/miner`) is richer if you rewrite the widget.

## Not ported

- ASUS fan profile switching through `ATKACPI` (`miner_app.py`) — use `on_start_action` /
  `on_stop_action` with the fan action from `ao-system` instead.
- Benchmark / intensity optimizer, price-history charts from the old
  dashboard, and the Vercel relay.

## Safety notes

- Wallet addresses live only in `config.toml`; they are redacted from logs and never included in the
  `miner` topic (only `wallet_configured`). `GET /miner/config` returns them to authenticated clients.
- `miner.start`, `miner.resume` and `miner.set_coins` are marked dangerous (they use power/heat).
- When the agent stops normally on Linux, child processes die with it; on Windows a WSL-side BzMiner
  can outlive an abruptly killed agent — it is swept (and possibly resumed) at the next agent start.

## Locked In mode

Locked In is a separate, opt-in switch on the Miner page and in Zebar. It can be
enabled only while mining and turns off when mining stops. It pauses selected
app processes without closing them, and Windows releases those pauses on request
or if the recovery worker exits unexpectedly. It leaves the Pearl Wallet, its descendants, the WSL miner and its
launcher, AlwaysOn, Zebar, system services, VPN and remote recovery tools alone.
Apps launched after activation, apps with unknown ancestry, and unrecognized or
unresponsive processes are skipped. Currently the reviewed paths are standard
Firefox, Chrome and Microsoft Office installations. If no app qualifies, the switch reports this; it can still run if the GPU maximum is available. Pausing a process preserves its state but does not necessarily release its GPU memory.

Process pauses are held by Windows state-change handles and automatically reverse
when those handles close, including if the worker crashes. The GPU power adjustment
is journaled for recovery after an interrupted worker.
It attempts the NVIDIA driver's advertised maximum power limit only after saving
the previous requested limit, verifies the change and restores that limit on exit.
The driver may refuse the change; the switch reports such errors. The miner's
thermal guard remains enabled and can reduce or stop mining. This mode cannot
guarantee a hashrate or profit increase.
