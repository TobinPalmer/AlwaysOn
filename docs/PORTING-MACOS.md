# Porting AlwaysOn to macOS

The agent already **compiles and runs on macOS**. Every OS-specific call sits behind a `platform/`
module. The macOS backends today return `ApiError::Unsupported` or `None`, and the PWA hides
anything the PC doesn't report in `/info.caps`. Porting is incremental: implement one function, its
capability lights up in the app, and nothing else changes. The web app, the HTTP/WS contract, auth,
the miner logic, AI, automations and shortcuts are all platform-neutral.

```bash
git clone git@github.com:TobinPalmer/AlwaysOn.git && cd AlwaysOn
(cd web && pnpm install && pnpm build)      # embeds into the binary
cargo build --release -p alwayson
./target/release/alwayson run               # foreground, prints pairing QR
./target/release/alwayson install           # ~/Library/LaunchAgents/com.alwayson.agent.plist (RunAtLoad + KeepAlive)
```

Develop the UI against mocks with `cd web && pnpm dev`, then open `http://localhost:5173/?mock=1`.

## How a platform module is shaped

Each crate has `src/platform/mod.rs`. It picks the backend with `#[cfg(...)]`, re-exports it, and
documents the functions every backend must provide (same names and signatures). Shared types live in
`mod.rs`. Business logic never uses `cfg`; it calls `platform::foo()`. Capabilities are computed
from the same functions (e.g. `asus_present()`, `power_supported()`), so returning real data is
enough for the UI to start showing a feature.

Add a backend like this:

1. Create `src/platform/macos.rs` (or split it out of `other.rs`).
2. Point the `cfg` in `mod.rs` at it.
3. Implement the functions.
4. Add `[target.'cfg(target_os = "macos")'.dependencies]` to that crate's `Cargo.toml` only.

## Checklist by crate

| Crate / file | What's there | macOS implementation hints |
| --- | --- | --- |
| `ao-system/src/platform/macos.rs` | Stub for fans/temps/power modes. sysinfo already provides CPU, memory, disks, network and processes on macOS. | **Fans/temps:** SMC via the `smc` / `macsmc` crates, or IOKit `AppleSMC` keys `F0Ac`, `TC0P`. **Battery health/cycles:** `ioreg -rn AppleSmartBattery` or IOKit. **Power:** `pmset sleepnow`, `osascript -e 'tell app "System Events" to shut down'`, `shutdown -h +N` (needs admin); keep-awake through `caffeinate -d -i -w <pid>` (already shaped as a `KeepAwake` guard). **Low Power Mode:** `pmset -a lowpowermode 1` maps to `os_power_mode` (Silent ↔ low power). **Wi-Fi:** `wdutil info` / `system_profiler SPAirPortDataType -json`. **ARP:** `arp -an`. Charge limit is supported on Apple Silicon via `bclm`/SMC `CHWA` (optional). ASUS functions stay `false`/`None`. |
| `ao-desktop/src/platform/other.rs` → add `macos/` | Everything returns Unsupported on non-Windows. | **Media:** `MRMediaRemoteGetNowPlayingInfo` (private) or the `nowplaying-cli` approach; AppleScript for Spotify/Music as a fallback. **Audio:** CoreAudio (`coreaudio-rs`). **Screen:** ScreenCaptureKit (`screencapturekit` crate) gives `ScreenCapturer` frames; it needs the Screen Recording permission. **Input:** CGEvent (`core-graphics` crate) for mouse/keyboard; needs Accessibility permission. **Windows:** `CGWindowListCopyWindowInfo` + AXUIElement for focus/minimize/close. **Camera:** AVFoundation (`nokhwa` with `input-avfoundation` works). The green camera LED is hardware-tied; never try to suppress it. **Icons:** `NSWorkspace iconForFile` → PNG. **Brightness:** `brightness` crate / DisplayServices. **Clipboard:** `arboard` is already a dependency and is cross-platform, so wire it in `other.rs` the same way. **Mic/talkback:** `cpal` is already a dependency. **Notifications:** `notify-rust` (already used by `alwayson`) works on macOS. |
| `ao-desktop/src/input.rs`, `screen.rs` | Small `#[cfg(windows)]` branches (DPI awareness, cursor overlay). | Add `#[cfg(target_os = "macos")]` siblings: retina scale factor from `CGDisplayPixelsWide` vs points. |
| `ao-extras/src/platform/other.rs` | VPN and Bluetooth/AirPods stubs. | **VPN:** Tailscale's CLI is `/Applications/Tailscale.app/Contents/MacOS/Tailscale status --json`; `scutil --nc list` covers other VPNs. **Bluetooth:** `system_profiler SPBluetoothDataType -json` includes AirPods L/R/case battery natively, so it's easier than on Windows. Connect/disconnect: `blueutil`. |
| `ao-extras/src/shell.rs` | Uses `cmd /C` on Windows. | `sh -lc` is already the non-Windows path. |
| `ao-miner/src/platform/macos.rs` | `SUPPORTED = false` (BzMiner is Linux/Windows + NVIDIA). | Leave it unsupported; the Miner tab hides itself. `on_ac_power()` already uses `pmset -g batt`. `idle_seconds()` returns `None`; implement it with `ioreg -c IOHIDSystem` → `HIDIdleTime` (ns) for idle automations. |
| `ao-packages/src/managers.rs` | Homebrew manager already written (`brew outdated --json=v2`, upgrade, search, install). | Add `softwareupdate -l` / `softwareupdate -ia` as an "macOS Updates" manager mirroring Windows Update. Add `mas` (Mac App Store) if wanted. |
| `ao-ai` | `agy` runs natively on macOS (Windows bridges through WSL). | Nothing to do; it uses `agy` from `PATH` (`~/.local/bin/agy`). |
| `alwayson/src/install.rs` | LaunchAgent install/uninstall already implemented. | Consider adding `ProcessType=Interactive` and logging to `~/Library/Logs/AlwaysOn`. Grant Screen Recording, Accessibility, Camera and Microphone to the binary once (System Settings → Privacy & Security). macOS prompts the first time each API is used, and those prompts need the GUI session, which a LaunchAgent has. |
| `ao-core/src/paths.rs` | Data dir: `~/Library/Application Support/AlwaysOn` via `dirs`. | Nothing to do. |

## Platform functions added after the macOS merge

The macOS bodies below were written without a Mac to compile on. They follow the existing patterns in
`platform/macos.rs` and are kept minimal. **Check them with `cargo check` on a Mac.**

| Crate / function | Windows | macOS (unverified) | Linux |
| --- | --- | --- | --- |
| `ao-system::platform::process_gpu()` → `pid → GPU %` | PDH `\GPU Engine(*)\Utilization Percentage`. The busiest engine type per pid, capped at 100 | empty map (cap `process_gpu` false) | empty map |
| `process_extras()` → `pid → ProcExtra{threads, priority, efficiency}` | Toolhelp snapshot (threads, base priority) + `GetProcessInformation(ProcessPowerThrottling)` | empty map (no `/proc`; candidates: `proc_pidinfo(PROC_PIDTASKINFO)`) | `/proc/<pid>/stat` |
| `process_handles(pid)` | `GetProcessHandleCount` | `None` | `None` |
| `suspend_process(pid, suspend)` | `NtSuspendProcess` / `NtResumeProcess` | SIGSTOP / SIGCONT via sysinfo | same as macOS |
| `set_efficiency(pid, on)` | EcoQoS (`SetProcessInformation`) + IDLE priority class | `Unsupported` (cap `process_efficiency` false) | `Unsupported` |
| `exe_meta(paths)` → `path → ExeMeta{description, version, signer, signed_known}` | one PowerShell call: `VersionInfo` + `Get-AuthenticodeSignature` | empty map (candidate: `codesign -dv`, Info.plist) | empty map |
| `relaunch(exe, args)` | `explorer.exe <exe>` (un-elevated; the original args are dropped) | spawns the binary detached, with args | same as macOS |
| `battery_report(dir)` → battery-report XML | `powercfg /batteryreport /xml /output <dir>\battery-report.xml` (design vs full-charge capacity history) | `None` (health history uses only the agent's own samples; candidate: `ioreg -rc AppleSmartBattery`) | `None` |
| `traceroute_command(host)` | `tracert -d -h 20 -w 800` | `/usr/sbin/traceroute -n -q 3 -w 1 -m 20` (same parser as Linux) | `traceroute -n …` |
| `net_app_take()` → pid → (rx, tx) bytes since last call | ETW real-time session on Microsoft-Windows-Kernel-Network (`platform/windows/etw.rs`; elevated only) | `Err` (cap `network_apps` false; candidate: `nettop -P -L 1 -J bytes_in,bytes_out`) | `Err` |
| `net_block_app(app, exe, block)` / `net_limit_app(app, exe, bps)` | `netsh advfirewall` rule pair / `New-NetQosPolicy` (upload only) | `Unsupported` (candidate: `pf` anchors; needs root) | `Unsupported` |
| `restart_adapter(name)` | `netsh interface set interface admin=disabled/enabled` | `Unsupported` (candidate: `networksetup -setairportpower`) | `Unsupported` |
| `event_log(levels, hours, limit)` | `Get-WinEvent` System + Application → JSON | `Unsupported` (501; `log show` is too slow for a phone request) | `journalctl -o json -r -p …` |
| `ao-desktop::platform::app_output_supported()` / `set_app_output(pid, device?)` | undocumented `IAudioPolicyConfig` WinRT factory (`Windows.Media.Internal.AudioPolicyConfig`, EarTrumpet's approach; two IIDs, pre/post build 21390) | `false` / `Unsupported` — CoreAudio has no per-process routing (cap `audio_app_output` false) | same as macOS |
| `ao-desktop::platform::loopback_supported()` / `loopback_open(sink, on_err)` → (handle, `LoopbackFormat`) (`/stream/audio`, cap `screen_audio`) | cpal input stream on the default *output* device = WASAPI loopback (`platform/windows/loopback.rs`) | `false` / `Unsupported` (candidate: ScreenCaptureKit `SCStreamConfiguration.capturesAudio`) | `parec --device=@DEFAULT_MONITOR@` f32 48 kHz stereo (`which parec`) |
| `ao-desktop::platform::element_at(x, y)` → `Option<UiElement>` (`input.element_at`, vision click bounds) | UI Automation `ElementFromPoint` + `CurrentBoundingRectangle`, walks up ≤2 levels from a label to its button / list item (`platform/windows/uia.rs`) | `Unsupported` (candidate: `AXUIElementCopyElementAtPosition`); proposals fall back to the model's `bounds` | `Unsupported` |
| `MediaCmd::Shuffle(bool)` / `MediaCmd::Repeat(RepeatMode)`, `MediaState.shuffle` / `.repeat` (`/media/shuffle`, `/media/repeat`) | GSMTC `TryChangeShuffleActiveAsync` / `TryChangeAutoRepeatModeAsync`; state only when `IsShuffleEnabled` / `IsRepeatEnabled` | commands: Spotify `set shuffling` / `set repeating`, Music `set shuffle enabled` / `set song repeat`; MediaRemote fallback `Unsupported`; state always `None` (UI hides the controls) | `Unsupported` / `None` |
| `ao-desktop::platform::capture_apps()` → exe names recording from a mic (auto-switch `call` trigger, cap `audio_switch_call`) | every active capture endpoint's `IAudioSessionManager2` sessions in `AudioSessionStateActive` → `GetProcessId` → exe | `Unsupported` (candidate: CoreAudio `kAudioHardwarePropertyProcessObjectList` + `kAudioProcessPropertyIsRunningInput`, macOS 14+) | `Unsupported` |
| `ao-desktop::platform::window_rect(id)` / `set_window_rect(id, rect)` | `GetWindowPlacement` / `SetWindowPlacement` (restored rect in workspace coords, physical px, + maximized) — saved layouts | `Unsupported` (cap `layouts_placement` false; candidate: AX `kAXPositionAttribute`/`kAXSizeAttribute` on the matching AXWindow, unimplemented) | `Unsupported` |
| `ao-desktop::platform::clipboard_owner_pid()` → `Option<u32>` (clipboard history `source_app`) | `GetClipboardOwner` → `GetWindowThreadProcessId`, falling back to the foreground window's process | `NSWorkspace.frontmostApplication.processIdentifier` (approximation: the app in front at copy time) | `None` |
| `ao-desktop::platform::flash_windows()` → flashed? (`/find-pc` `flash`) | `EnumWindows` (visible, unowned, titled) + `FlashWindowEx(FLASHW_ALL, 10)` | `Unsupported` → `flashed:false` (candidate: `NSApp requestUserAttention`, but the agent has no Dock icon) | `Unsupported` |
| `ao-desktop::platform::toast_supported()` / `toast_show(tag, xml, on_event)` (`POST /notify` buttons / reply box, `notify.reply`, `notify.status`) | WinRT `ToastNotificationManager` + `ToastNotification` with `Activated`/`Dismissed` handlers kept alive in-process (`platform/windows/toast.rs`; AUMID = Windows PowerShell's) | `false` / `Unsupported` (needs a signed bundle + `UNUserNotificationCenter`; plain notifications still go through the notifier) | `false` / `Unsupported` |
| `ao-desktop::platform::displays()` → `Vec<DisplayInfo>` (`GET /display` `monitors`) | `QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS)` + `DisplayConfigGetDeviceInfo` (source/target names, advanced colour) + `EnumDisplaySettingsExW` (modes) | `Unsupported` → `/display` falls back to `{brightness}` (candidate: `CGGetActiveDisplayList` + `CGDisplayCopyAllDisplayModes`) | `Unsupported` (candidate: XRandR) |
| `ao-desktop::platform::set_display_refresh(id, hz)` | `ChangeDisplaySettingsExW` (`CDS_TEST`, then `CDS_UPDATEREGISTRY`) | `Unsupported` (candidate: `CGDisplaySetDisplayMode`) | `Unsupported` |
| `ao-desktop::platform::set_display_hdr(id, on)` | `DisplayConfigSetDeviceInfo(DISPLAYCONFIG_SET_ADVANCED_COLOR_STATE)` (runtime-unverified on the Zephyrus) | `Unsupported` (no public API) | `Unsupported` |
| `ao-desktop::platform::display_ddc_brightness(id)` / `set_display_ddc_brightness(id, v)` | dxva2 `GetPhysicalMonitorsFromHMONITOR` + `GetVCPFeatureAndVCPFeatureReply` / `SetVCPFeature(0x10)` | `Unsupported` (candidate: IOKit I2C / `m1ddc`-style IOAVService, private) | `Unsupported` (candidate: `ddcutil`) |
| `AudioSession.output` (field) | `GetPersistedDefaultAudioEndpoint` per pid; the mixer also lists apps routed to non-default outputs | always `None` (no sessions on macOS) | — |
| `ao-extras::platform::game_running(patterns)` → `Option<String>` (automation pause "while gaming") | one PowerShell call: `SHQueryUserNotificationState` (D3D fullscreen / presentation mode) + process list matched against the miner's game list and launcher folders (`steamapps\common`, Epic, GOG, Xbox) | `ps -axo comm=` matched against the game list only (no fullscreen probe) | `/proc/*/comm` + `exe` path (game list + `steamapps/common`) |
| `ao-extras::platform::bt_nodes()` → `BtNode.last_connected_ms` (Bluetooth `last_connected_ms`) | `DEVPKEY_Bluetooth_LastConnectedTime` `{2BD67D8B…} 11`, queried per device node | `None` (system_profiler has no last-connected time; the agent's own seen-connected memory fills it) | `None` (same) |
| `ao-extras::platform::ipvanish_dir()` → `Option<PathBuf>` (IPVanish settings + server catalog: city, kill switch, DNS protection, `/vpn/ping`) | `%LOCALAPPDATA%\IPVanish\VPN` | `None` (IPVanish's macOS app keeps its settings elsewhere; unported) | `None` |
| `ao-extras::platform::ping_raw(host)` → raw output (`/vpn/ping`, parsed by `parse_ping`) | `ping -n 3 -w 1000` | `/sbin/ping -n -c 3 -W 1000` (output format matches the Linux parser's `min/avg/max` line; unverified) | `ping -n -c 3 -W 1 -i 0.3` |
| VPN status `traffic {rx_bytes, tx_bytes}` | tunnel adapter's .NET `NetworkInterface.GetIPStatistics()` | not reported (`null`) | not reported (`null`) |
| `ao-packages::platform::{restore_point_create, restore_point_last}` (`POST /packages/restore_point`, cap `restore_point`) | `Checkpoint-Computer` (refuses up front when the agent isn't elevated; never elevates) / `Get-ComputerRestorePoint` | `Err` / `None` (cap false; Time Machine `tmutil localsnapshot` would be the analogue, unimplemented) | `Err` / `None` |
| `ao-packages::platform::disk_free()` → `(drive, free bytes)` (packages topic `disk`) | `DriveInfo($env:SystemDrive).AvailableFreeSpace` | `/bin/df -Pk /` (unverified) | `df -Pk /` |
| `ao-system::platform::file_poster(path, kind, size)` → `Poster{img, page_count, duration_s}` (`/files/preview`) | `IShellItemImageFactory::GetImage` (thumbnail handlers only) + `PKEY_Document_PageCount` / `PKEY_Media_Duration` | `qlmanage -t -s N -o <tmp>` → PNG, `mdls` `kMDItemNumberOfPages` / `kMDItemDurationSeconds` | `pdftoppm`/`pdfinfo`, `ffmpeg`/`ffprobe`, `heif-convert` (missing tool → no poster) |
| `/files/restore` (trash crate `os_limited`) | Recycle Bin list + restore | 501 (no public API) | XDG Trash |
| `ao-packages::platform::winupdate_paused_until()` | registry `HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings\PauseUpdatesExpiryTime` | `None` | `None` |
| `ao-packages::platform::{driver_devices, driver_delete_cmd, elevated}` (`/packages/versions`, `/packages/rollback`, `driver.rollback`, cap `driver_rollback`) | `Win32_PnPEntity` by service + `pnputil /enum-devices /drivers`; rollback = `pnputil /delete-driver oemNN.inf /uninstall` | `[]` / `None` / `false` (cap false: no driver store) | `[]` / `None` / `false` |
| `ao-packages::platform::{WU_PAUSE, winupdate_pause(days)}` (`POST /packages/winupdate/pause`, cap `winupdate_pause`) | true; PowerShell writes/removes the `HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings` Pause*Time values (refuses up front when the agent isn't elevated; never elevates) | false / `Err` (501) | false / `Err` (501) |
| `ao-packages` `Manager::installed()` (`GET /packages/installed`) | `winget list` | Homebrew `brew list --versions` (parser `parse_brew_versions`; unverified on a Mac) | `dpkg-query -W` (apt), `cargo install --list`, `npm`/`pnpm ls -g` |
| `ao-miner::platform::steam_roots()` → Steam install dirs (`/apps/installed`) | `%ProgramFiles(x86)%\Steam`, `%ProgramFiles%\Steam` (other libraries come from `libraryfolders.vdf`) | `~/Library/Application Support/Steam` (path unverified; macOS games are `.app` bundles, which the exe heuristic doesn't pick, so expect few or no results; cap `miner_installed_games` false) | `~/.steam/steam`, `~/.local/share/Steam`, Flatpak `~/.var/app/com.valvesoftware.Steam/.local/share/Steam` |
| `ao-miner::platform::epic_manifest_dirs()` / `xbox_game_dirs()` | `%ProgramData%\Epic\EpicGamesLauncher\Data\Manifests` / `<C..Z>:\XboxGames` | empty | empty |
| `ao-miner::platform::GPU_TUNING` (const; gpu_oc / `gpu.set_power_limit` / benchmark via the host `nvidia-smi`) | true | false (no NVIDIA driver) | true |
| `ao-miner::platform::INSTALLED_GAMES` (const; cap `miner_installed_games`) | true | false | true |
| `ao-system::platform::startup_list()` / `startup_set(item, enabled)` (`/startup`) | Run keys + Startup folders + logon tasks; `StartupApproved` blobs / `Enable-/Disable-ScheduledTask` (`platform/windows/startup.rs`) | `Unsupported` (cap `startup` false; candidates: `~/Library/LaunchAgents`, `SMAppService` login items) | `Unsupported` (candidate: XDG `~/.config/autostart`) |
| `exe_icon_png(path, size)` (`/processes/icons`) | `SHDefExtractIconW` → `GetIconInfo`/`GetDIBits` → PNG (`platform/windows/procmeta.rs`) | `None` → 501 (cap `process_icons` false; candidate: `NSWorkspace iconForFile`) | `None` → 501 |
| `wifi_state()` / `wifi_connect()` / `wifi_set_enabled()` / `wifi_prefer_ethernet()` (`/network/wifi*`) | `netsh wlan` + NetAdapter cmdlets (`platform/windows/wlan.rs`) | `networksetup -getairportpower / -listpreferredwirelessnetworks / -setairportnetwork / -setairportpower` + the existing `wifi()` for the current network; no scan (`scan_error`), `other_link` unknown so Wi-Fi off is refused, prefer-Ethernet `Unsupported` (`platform/macos/wlan.rs`) | `nmcli` (`platform/linux/wlan.rs`); prefer-Ethernet `Unsupported` |
| `ao-system::platform::wake_sys()` → `WakeSys` (`/power/wake`, `power.wake`) | one PowerShell call (`platform/windows/wake.rs`): `powercfg /lastwake`, `/devicequery wake_armed`, `/query … RTCWAKE`, `/waketimers`, Power-Troubleshooter 1 / Kernel-Power 42 events, `Get-NetAdapterPowerManagement`, `HiberbootEnabled` | `None` → 501 (cap `power_wake` false; candidates: `pmset -g log` wake reasons, `pmset -g sched`) | sysfs wired NIC + `ethtool` Wake-on + `device/power/wakeup`, rtc0 `wakealarm` |
| `set_wake_timer(at_ms?)` → resumes? | `CreateWaitableTimerW` + `SetWaitableTimer(fResume=TRUE)` (handle kept open) | `Unsupported` (`pmset schedule wake` needs root) | writes `/sys/class/rtc/rtc0/wakealarm` (needs write access, else `Unsupported`) |
| `reboot_pending()` → `RebootSys` (`power.reboot`) | `WindowsUpdate\Auto Update\RebootRequired`, CBS `RebootPending` (key last-write time = since), `PendingFileRenameOperations`; titles via WU COM `Search('RebootRequired=1')` | `None` | `/var/run/reboot-required(.pkgs)` |
| `net_block_ip(ip, block)` (`network.block_device`) | `netsh advfirewall` rule pair `AlwaysOn block device <ip>` (remoteip, in + out; needs elevation) | `Unsupported` | `Unsupported` |
| `hw_ppt_supported(dev)` / `hw_set_ppt(dev, watts)` (`/perf/limits`, cap `perf_limits`) | ATKACPI DSTS/DEVS on the ASUS power-limit devices (SPL 0x001200A3, sPPT 0x001200A0, fPPT 0x001200C1, GPU boost 0x001200C0; write-only) | `false` / `Unsupported` | `false` / `Unsupported` (candidate: asus-wmi `ppt_*` sysfs) |
| `hw_gpu_mux_supported()` / `hw_set_gpu_mux(ultimate)` (`/perf/gpu-mode` Ultimate + `on_restart`) | ATKACPI 0x00090016 (0 = Ultimate, 1 = Optimus; applies after a restart) | `false` / `Unsupported` | `false` / `Unsupported` (candidate: asus-wmi `gpu_mux_mode`) |
| `cpu_boost()` / `set_cpu_boost(idx)` (async; cap `cpu_boost`) | `powercfg /qh` + `/setacvalueindex` + `/setdcvalueindex` PERFBOOSTMODE on the active scheme, then `/setactive` | `None` / `Unsupported` | `None` / `Unsupported` |
| `cpu_sensors()` → `(cpu_mhz, cpu_w)` (`perf.sensors`) | PDH `Processor Information(_Total)\Processor Frequency` × `% Processor Performance`; `Energy Meter(*)\Power` for the package (mW → W; counter naming varies by CPU, unverified beyond Ryzen AI) | `(None, None)` (candidate: `powermetrics`, needs root) | `(None, None)` |
| `cpu_core_mhz()` → MHz per logical CPU (`system.cpu.per_core_mhz`) | PDH `Processor Information(*)\Processor Frequency` × `% Processor Performance` per `group,core` instance | empty (omitted; candidate: none without root, `powermetrics` needs it) | cpufreq `scaling_cur_freq` |
| `cpu_clusters(brand)` → `Vec<CoreCluster>` (`system.cpu.clusters`) | `GetLogicalProcessorInformationEx(RelationProcessorCore)` EfficiencyClass + GroupMask, cached; named by `group_clusters` | empty, unverified (candidate: `sysctl hw.nperflevels` / `hw.perflevel0.logicalcpu` → "Performance"/"Efficiency cores" via `group_clusters`) | empty |
| `disk_health()` async → `Vec<DriveHealth>` (`system.disks[].smart`, every 30 min) | PowerShell `Get-Partition` → `Get-PhysicalDisk` HealthStatus + `Get-StorageReliabilityCounter` (wear/temp/hours need elevation) → `parse_disk_health` | empty (candidate: `diskutil info -plist` `SMARTStatus`) | empty (candidate: `smartctl -j`, needs root) |
| `crash_event_since(ms)` (async; Stability Guard) | `Get-WinEvent` Kernel-Power 41 / WHEA-Logger level 1-2 since `ms` | `None` (guard never trips) | `None` |
| `agent_runtime()` (`/system/static` `os.runtime`) | `AgentRuntime::native()` | `AgentRuntime::native()` | `wsl` (binfmt WSLInterop; version from `/proc/sys/kernel/osrelease`, distro from `WSL_DISTRO_NAME`) / `container` (`/.dockerenv`, `/run/.containerenv`) / native |
| `foreground_pid()` (`/battery/apps` foreground minutes) | `GetForegroundWindow` + `GetWindowThreadProcessId` | `None` (candidate: `NSWorkspace.frontmostApplication.processIdentifier`) | `None` |
| `kbd_backlight()` / `set_kbd_backlight(0-3)` (`/lighting`) | ASUS ATKACPI `0x00050021` (DSTS bit 0x10000 = present, low 7 bits = level; DEVS `0x80\|level`; **unverified on the Zephyrus G16**) | `None` / Unsupported (Apple keyboards' backlight has no public API; `lighting` cap false) | `/sys/class/leds/*::kbd_backlight` brightness scaled to 0-3 |

## Capabilities you'll gain as you go

The UI reads `/info.caps` and hides missing features:

| Implement | Caps |
| --- | --- |
| SMC fans | `fans` (and `perf` if you map low-power) |
| ScreenCaptureKit | `screen`, `screen_stream` |
| CGEvent | `input` |
| AVFoundation | `camera` |
| cpal mic | `mic`, `talkback` |
| CoreAudio | `audio` |
| MediaRemote | `media` |
| system_profiler | `airpods` |

## Testing

```bash
cargo test --workspace          # unit tests are platform-neutral (parsers, state machines)
cargo clippy --workspace --all-targets
```

The parsers (`parse_brew_outdated`, ping, ARP, …) are pure functions with fixture tests. Follow
that pattern: shell out, then parse in a pure function, then test the parser with captured output.
