# AlwaysOn

Your PC in your pocket. **AlwaysOn** is a small Rust agent that starts with Windows and keeps running when no
window is open (like T3 Code's background connector), plus an installable **phone PWA** that does everything
with the computer except write code: watch it, mine on it, update it, cool it, see through its camera, and ask
Gemini about it.

<p align="center">
  <img src="docs/screenshots/home-dark.png" width="230" alt="Home">
  <img src="docs/screenshots/miner-dark.png" width="230" alt="Miner">
  <img src="docs/screenshots/assistant-dark.png" width="230" alt="Assistant">
</p>

## Features

| Area | What you can do from the phone |
|---|---|
| **Home** | Live widgets you can rearrange (CPU/GPU/RAM, temps, miner, battery, weather, calendar, AI briefing). Long-press a widget to ask about it, explain it, edit it or remove it. Long-press the tab bar to open the command palette. |
| **Miner** | Replaces the old hand-started dashboard. Start, stop and restart, pick a coin, see hashrate, shares, temps and earnings, read the live log, edit config. "Optimize" asks Gemini to tune it. Watchdog, idle-only and thermal rules. |
| **System** | Everything Zebar shows: CPU, GPU, RAM, disks, disk I/O, network, battery, uptime, processes (kill, set priority, AI "what is this?"), timeline of everything that happened. |
| **Performance** | ASUS performance modes (falls back to the Windows power mode), fan curves (AI fan-curve designer), Windows power plans, sleep/restart/shut down with a delay. |
| **Packages** | Windows Update, winget, apt (WSL), npm/pnpm, cargo, rustup, agy (Windows + WSL), brew on macOS: upgrade one or all, live logs, AI log doctor when an upgrade fails. |
| **Camera & mic** | Ring-style live view and talkback. Streams only while you're watching, through the real OS camera APIs, so **the camera LED is always on while it streams**. The PC shows a toast and the timeline records every session. |
| **Media & screen** | Now playing, volume per app, audio outputs, Bluetooth/AirPods, screenshots and live screen view. |
| **Everyday** | Files (browse, search, download, upload), clipboard sync and history, Tailscale/VPN, notifications, weather, calendar, find-my-PC, text-to-speech, Wake-on-LAN, remote keyboard/trackpad, terminal. |
| **Automations** | "When X, do Y" rules and one-tap shortcuts. Gemini drafts them from a sentence. |
| **AI everywhere** | Gemini through your **enterprise subscription** (via the official `agy` CLI, every model it offers): chat with screen/camera/image attachments, a command bar ("silent fans and pause mining"), "Explain this" on any card, briefings, anomaly watcher, daily digest, vision. The AI only *proposes* actions; you confirm them (hold-to-confirm for dangerous ones). |

<p align="center">
  <img src="docs/screenshots/system-dark.png" width="200" alt="System">
  <img src="docs/screenshots/performance-dark.png" width="200" alt="Performance">
  <img src="docs/screenshots/camera-dark.png" width="200" alt="Camera">
  <img src="docs/screenshots/packages-dark.png" width="200" alt="Packages">
</p>
<p align="center">
  <img src="docs/screenshots/automations-dark.png" width="200" alt="Automations">
  <img src="docs/screenshots/media-dark.png" width="200" alt="Media">
  <img src="docs/screenshots/weather-dark.png" width="200" alt="Weather">
  <img src="docs/screenshots/home-light.png" width="200" alt="Home (light)">
</p>

Design: Apple-style, with spring physics, swipe-back, haptics and live motion. You get a few good choices instead of a
wall of switches (appearance, accent, density, motion, haptics, widget layout). The design research behind it
is in [`docs/DESIGN-RESEARCH.md`](docs/DESIGN-RESEARCH.md).

## Architecture

```
phone (PWA, Svelte 5)  ──HTTPS (Tailscale)──▶  alwayson.exe  (Rust, axum, one binary, serves the PWA too)
                                                 ├─ ao-system    telemetry, processes, battery, network
                                                 ├─ ao-desktop   camera/mic, screen, media, input, clipboard, power
                                                 ├─ ao-miner     miner supervisor (replaces the manual dashboard)
                                                 ├─ ao-packages  Windows Update, winget, apt, npm, cargo, …
                                                 ├─ ao-extras    files, weather, calendar, VPN, automations, …
                                                 ├─ ao-ai        Gemini via `agy` (enterprise subscription)
                                                 └─ ao-core      config, auth, events, platform helpers
```

- **One binary.** `alwayson.exe` runs at login as a scheduled task with highest privileges (on macOS,
  `alwayson` runs as a LaunchAgent in your login session). It serves the REST/WebSocket API and the built
  PWA on port 7777.
- **Pairing.** The phone asks to pair, the PC shows a 6-digit code, and the phone gets a device token.
  Manage devices in Settings → Devices or with `alwayson devices`.
- **Platform code is isolated** in each crate's `platform/` module, with capability flags (`caps`) that the
  UI respects. Windows and macOS backends live side by side (`#[cfg(...)]`); see
  [`docs/PORTING-MACOS.md`](docs/PORTING-MACOS.md).

Docs: [API](docs/API.md) · [AI](docs/AI.md) · [Miner](docs/MINER.md) · [Agent rules](docs/AGENT-RULES.md) ·
[Web app](web/README.md)

## Setup (Windows)

```sh
# from WSL or Git Bash; needs Rust on Windows and pnpm
scripts/build-windows.sh release      # builds web/ then alwayson.exe → dist/alwayson.exe
```

```powershell
# PowerShell as admin
dist\alwayson.exe install             # scheduled task at login (highest privileges), starts it now
tailscale serve --bg 7777             # https://<pc>.<tailnet>.ts.net
dist\alwayson.exe status
```

For automatic local releases on this Windows PC, run `scripts/install-local-ci.sh` once in WSL.
Each commit then builds the committed web app and Windows agent, replaces the installed executable,
and restarts the AlwaysOn scheduled task. The hook reports build failures after the commit, and the
installer restores the previous executable if the new agent fails its health check. Run
`scripts/local-ci.sh` to build and install the current commit manually. The restart briefly interrupts
the phone connection and may interrupt an active miner session.

## Setup (macOS)

```sh
# on the Mac; needs Rust (rustup or Homebrew), pnpm and the Xcode command line tools
scripts/build-macos.sh release        # builds web/ then alwayson → dist/alwayson (ad-hoc signed)
dist/alwayson install                 # LaunchAgent ~/Library/LaunchAgents/com.alwayson.agent.plist, starts it now
tailscale serve --bg 7777             # https://<mac>.<tailnet>.ts.net
dist/alwayson status                  # logs: ~/Library/Logs/AlwaysOn/
```

macOS asks for Camera, Microphone, Screen Recording, Accessibility and Automation the first time each
feature is used (System Settings → Privacy & Security). Set `SIGN_IDENTITY="Apple Development: …"` when
building so these grants survive rebuilds. Features macOS can't do (fan control on Apple Silicon, charge
limit, GPU mode, power plans, GlazeWM, the miner) report `false` in `caps` and are hidden in the app.
Optional helpers: `brew install blueutil mas` (Bluetooth connect, Mac App Store updates).

**On the phone:** install Tailscale with the same account, open `https://<pc>.<tailnet>.ts.net` in Safari,
enter the 6-digit code shown on the PC, then Share → **Add to Home Screen**.
For a quick test on the same Wi-Fi, `http://<pc-ip>:7777` also works (no HTTPS, so no camera or install).

Other commands: `alwayson run [--port N]`, `alwayson pair`, `alwayson devices`, `alwayson uninstall`.

### macOS feature notes

The macOS agent currently skips the VPN/IPVanish integration and the remaining
platform-specific VPN helpers. Those features are TODO for macOS. Android
Simulator management is available under **More → Android Simulator**.

## Development

```sh
cargo test --workspace && cargo clippy --workspace
cd web && pnpm install && pnpm dev    # open http://localhost:5173/?mock=1 for a fully simulated PC
pnpm check                            # svelte-check, 0 errors / 0 warnings
pnpm shots home miner --dev           # phone-sized screenshots → web/shots/
```

### Codex accounts

Open **More → AI Usage → Codex accounts** on a computer running CLIProxyAPI v8. **Ping all ready accounts** sends one minimal inference request to each available Codex login in parallel. Each request consumes a small amount of quota. CLIProxyAPI chooses the model for its built-in verification prompt. Accounts at their limit, disabled, unavailable or needing sign-in are listed separately. The provider controls each window and an existing window keeps its original reset time.

AlwaysOn connects to the local proxy on port 8317 using the management key in `~/cliproxyapi/.management-key`. Set `ALWAYSON_CLIPROXY_PORT` or `ALWAYSON_CLIPROXY_KEY_FILE` on the agent to change those defaults. Refreshing or opening the page only reads account status. The account list uses masked labels and opaque handles. **Retry session** requests a single refresh of that registration. If the provider has revoked access or reports HTTP 401, use **Sign in again**.

#### CPX remote controls

Install CPX using its installer and keep its checkout, Python environment and offline Cargo dependencies on the computer. AlwaysOn resolves `~/.local/bin/cliproxy-hub` to the installation under `target/release`. Override that executable path with `ALWAYSON_CPX` on macOS or Linux. Windows uses the configured WSL distribution and user. On first use, the agent compiles a local adapter against the installed CPX modules and lockfile under `~/.cache/alwayson/cpx`. It rebuilds when those sources change. A missing checkout or incompatible CPX version can prevent the controls from loading.

- **Accounts** shows live quota windows, HTTP errors and account priority. Select a login to reconnect, change routing priority, make it primary, clear cooldowns, or disable it. **Sign in again** on a failed account opens the matching account. Choose **Device sign-in** to approve on the phone or **Use saved login** for KeePass. **Show browser** and browser sign-in links need Chromium or a browser on the computer.
- **Add account** accepts an existing login or a pasted email, password and Base32 setup key on three lines. Review the details before saving. CPX saves both factors together, syncs the encrypted vault and connects new logins. Phone verification prompts appear in AlwaysOn. For a device-only login, use a device code or Chromium under **Without KeePass**.
- **Vault** lists shared entries, including those missing a local session. Edit or delete a login from its details. Close KeePassXC before syncing. **Sync vault** can remove shared sessions for entries deleted from the vault. If cleanup is deferred, unlock and sync again. This tab also contains the shared directory, pairing, password and cache controls.
- **Proxy** shows traffic and service health. Choose automatic or manual HTTP 401 recovery, run a live probe, review recovery steps, or sync T3 models. Linux and WSL also support service restart and proxy updates.

CPX requires HTTPS or loopback and a paired device with screen permission. The GUI displays account emails and temporary sign-in codes. The agent sends structured operations through a private pipe, with a one-use device ticket for each operation. CPX handles saved credentials on the computer. Closing the sheet cancels a pending sign-in. A vault write or sync already in progress may finish after closing. Check its result before retrying.

Run `python3 scripts/test-cpx.py` to test the adapter against a temporary account pool with simulated OAuth. After a web build, run `node scripts/test-cpx.mjs` from `web/` to test the GUI against simulated responses.

### Coffee Bean

Coffee Bean now runs on an Android emulator like Salt & Straw. The agent needs the Android SDK, a compatible system image and the locally supplied Coffee Bean APK. **Create account** saves the account with a generated or chosen password, launches the APK on the selected phone and displays its touch screen. One press also runs the automatic sign-in: AlwaysOn fills the saved email and password on the Coffee Bean login form and taps the login button. When the verification email arrives, AlwaysOn opens the verification link inside the app for you; **Open verification on phone** remains as a manual fallback. Pick any registered phone under **Phone**, or set up a dedicated **Coffee Bean** device. Saved accounts reopen on their assigned phone with **Open on phone**, and **Reset device** erases an emulator and reinstalls the templates. The inbox checks for new mail for about a minute after signup. Use **Refresh** to check again.

### Stats & Wrapped

**More → Stats & Wrapped** shows annual page visits, distinct pages, active days and the most visited pages. Visits start when this version is installed and stay in this browser. Only page names and counts are saved alongside the active dates. Account totals come from the connected computer's ledger, including archived accounts. Entries without dates count toward lifetime totals. Wrapped opens by default on December 31 and is available year-round.

### Salt & Straw ordering

Select an Android emulator or set up a dedicated one from Salt & Straw. The agent needs the Android SDK, a compatible system image and the locally supplied Salt & Straw APK with its splits. **Create account & open app** saves the account, launches the APK and displays its touch screen. If the app fails to launch, use **Open Salt & Straw** to retry on the same device.

To return to an existing account, tap its email under **Saved accounts**. **Open app** takes you back to its assigned phone. If that phone was reset or removed, **Open & sign in** uses the available phone named below the button and opens the sign-in form when the shortcut is available. This keeps your account and inbox, leaves other accounts on their phones and does not count as a signup. If every phone is in use, wait for a phone to become available or use **Manage devices**.

1. Tap **Sign in** under the emulator or in full screen. One press runs the whole pipeline: AlwaysOn dismisses the intro cards, opens **More** and selects **Log In**, focuses the empty email field, fills it with the saved address for this emulator session and taps **Continue** in Salt & Straw. If the shortcut is unavailable, open the form yourself, focus the empty field and tap **Type email**.
2. Wait for the sign-in email. AlwaysOn watches the inbox and opens the sign-in link for you in Salt & Straw on the same emulator as soon as it arrives. The **Open sign-in link** (**Open link** in full screen) button remains as a manual fallback. Confirm you’re signed in in the app. Saved Cards then opens and the agent adds a card for you: a freshly generated synthetic Visa test number (Luhn-valid) with fixed expiry, security code and ZIP, then taps Save. Review the card in the app before checkout.

AlwaysOn checks the inbox for about 90 seconds after filling the address. Use **Check inbox** to check again. Only the latest matching link is available for up to ten minutes.

**Auto order: single scoop** builds one default single-scoop pickup cart on the account bound to the selected phone, then drives the in-app checkout with the same temporary helper: it applies the optional coupon code you type and advances toward payment. The automation stops at the card-entry step and never taps the final order-submit button, so you review the card details and place the order yourself in the app.

The shortcut uses a temporary Android test helper that reads the app's on-screen controls. It has no network or storage permissions. The agent installs it for each action and removes it afterward. In `auto` mode the helper focuses the empty email field on the Salt & Straw login form, fills it and clicks Continue without a human tap. The macOS and Linux builds include it when Android SDK Platform 35 and Build Tools 35.0.0 are available at build time. Use `ANDROID_SDK_ROOT` for a custom SDK path and `ALWAYSON_ANDROID_BUILD_TOOLS` for a different Build Tools version. Building the helper also requires a JDK (tested with JDK 21).

**Opening Salt & Straw through AlwaysOn starts a 30-minute idle timer on that emulator, including shared devices.** Touches, typing, Android keys and sign-in actions restart the timer. Watching the stream, checking mail and keeping the simulator running in the background do not. You can close the PWA or stop the simulator. The computer agent checks the deadline every 30 seconds and resumes pending timers after a restart.

When the timer expires, the agent erases all local accounts, files and settings across every app on that emulator. It reinstalls the original apps and verifies that Android assigned a fresh ID. Computer-side accounts and mail remain available. The clean device stays ready without another automatic wipe until you open Salt & Straw again. You can also tap **Reset device** and confirm the named emulator to reset immediately or retry an incomplete reset.

During setup and after each reset, AlwaysOn enables notifications for all installed apps that support them, including built-in apps. Android policy restrictions still apply. Salt & Straw also receives approximate and precise location access while in use. Existing emulators get the location permissions the next time you launch Salt & Straw through AlwaysOn. Other permissions keep their own prompts.

The live screen targets 20 frames per second and sends a native-resolution still after motion stops. It supports multiple fingers and full screen. If the emulator lacks live control, the viewer falls back to snapshots and single-touch input. Stop and start older emulators to enable live control.

The agent keeps **Android clone 1** and the dedicated **Salt & Straw** phone running when both are registered. Opening the Salt & Straw page wakes a stopped phone in the pair. The title shows which phone you’re controlling, including in full screen. Only that phone streams video.

**Swap** switches to the other phone. If the dedicated phone needs an account, it’s already selected in **New account**. Check the details and tap **Create account & open app**, or close the sheet to stay on your current phone. Further taps switch between live sessions without another signup. Each phone keeps its own 30-minute timer. A reset ends that phone’s session. Swap never creates or erases a phone. Use **Manage devices** for setup.

AlwaysOn loads the Abbot Kinney pickup menu from Thanx. Choose a scoop size, flavors, serving style and toppings for an item estimate. To add one item, select the same account you used to start a pending pickup cart on Thanx. AlwaysOn remembers the verified cart ID for each account. If Thanx omits the phone cart from order history or the saved cart has expired, enter the new ID once. AlwaysOn checks current prices and choices before adding the item and requesting cart validation. Check the cart on Thanx before retrying an interrupted request. Review discounts, tips and payment there. AlwaysOn never submits the purchase.


### Shared inboxes for Insomnia, Coffee Bean and Salt & Straw

Choose **Settings → Mail provider** on the selected computer. AlwaysOn checks the provider before saving. Only new managed inboxes use this setting. Existing mail stays with its original provider. There is no automatic failover.

[DropMail](https://dropmail.me/api/) generates a random address on a permanent domain. The agent saves its restore key and restores expired sessions when you check mail again. Mail sent while the address is inactive may be lost. Sync promptly to archive messages before the session expires. AgentMail requires a configured key and available inbox quota.

The default is [DuckMail](https://duckmail.sbs/en/api-docs). AlwaysOn checks the current verified public domains and requests no automatic expiry for saved accounts. The agent stores the mailbox password locally and signs in when syncing mail. Protect the AlwaysOn data directory. No DuckMail API key is needed for public domains.

Leave the address blank for automatic creation. Coffee Bean and Salt & Straw also accept an available address on a verified public DuckMail domain. Entering your own email in Insomnia skips inbox creation. A failed merchant signup can leave a remote inbox behind. Removing a local account leaves remote mail intact.

Existing AgentMail accounts and the optional Salt & Straw AgentMail picker still use the original key. Set `AGENTMAIL_API_KEY` in the agent process or put the key in `mail/agentmail-key` under the AlwaysOn data directory on each host. On macOS the file is `~/Library/Application Support/AlwaysOn/mail/agentmail-key`. Locally archived mail remains available offline.

Tap an account to sync mail and reveal **Copy email**. Coffee Bean also offers **Copy password**. Tap a subject to read the message. Remote HTTPS images load automatically when you open a message. This can tell the sender that you opened it.

Tap a link to open it. Hold a link to **Copy link** or **Highlight similar links**. AlwaysOn remembers selections in this browser per service and sender. It matches recurring URL paths and query names, ignoring common tracking parameters and changing codes. Matching messages show a shortcut in the inbox using that message’s own URL. Hold it again to stop highlighting. Checking for matches does not open the links or load remote images.

Opening or refreshing an inbox saves message bodies in the agent’s data directory under `inbox/`. Each account has a separate archive, including messages that later expire at the provider. The archive stays on that computer when an account is removed from the active list.

### Account cleanup

Coffee Bean and Salt & Straw account rows support a trailing swipe or the Delete/Backspace key. Deleting
an account removes it from the active ledger and keeps a private backup in the module configuration.

### Release automation

Run `scripts/release-all.sh 0.1.14` from macOS to run checks, build the phone PWA, create the matching
macOS agent, restart the local launch agent, deploy the prebuilt web output to Vercel, push `main`, tag
the release, and wait for the Windows workflow. With no version argument, the script selects the next
patch version when the current version already has a release tag. Set `ALWAYSON_SKIP_WINDOWS_WAIT=1` when
the Windows workflow should continue in the background.
