# Working on AlwaysOn (rules for contributors and coding agents)

Read `docs/API.md` (contract) and `docs/DESIGN-RESEARCH.md` (UI rules) first.

## Layout
- `crates/ao-core` – runtime shared by everything: `Ctx`, `Hub` (pub/sub + latest cache), `ActionRegistry`,
  `Timeline`, `ApiError`, `cmd` helpers (no-console-window process spawning, WSL bridge, PowerShell), paths, config.
  **Do not edit ao-core** without coordinating (it's the coordinator's). If you need something small, add it
  in your own crate.
- `crates/ao-<module>` – one crate per feature area. Each exposes `pub fn router() -> ModRouter` (mounted under
  `/api/v1`, behind auth) and `pub async fn start(ctx: Ctx)` (register caps + actions, spawn loops; must return fast).
- `crates/alwayson` – the binary (server, auth, ws, install, embedded PWA).
- `web/` – Svelte 5 + Vite + TS PWA.

## Platform code (macOS port must stay easy)
- Inside a crate put OS-specific code in `src/platform/{windows,linux,macos}.rs` (or dirs) behind
  `#[cfg(target_os = "...")]`, with one shared trait/fn signature in `src/platform/mod.rs`.
- Every platform must **compile**. Unimplemented = return `Err(ApiError::Unsupported(..))` and `ctx.set_cap(name,false)`.
- Platform-only deps go under `[target.'cfg(windows)'.dependencies]` etc. in **your crate's** Cargo.toml.
  Don't edit the root `Cargo.toml` (add deps with explicit versions in your crate instead).
- Primary target: the agent runs natively on **Windows 11** (ASUS ROG Zephyrus G14, NVIDIA GPU) as an elevated
  logon task. Linux tools/BzMiner/apt live in **WSL Ubuntu**, reached through `ao_core::cmd::linux_command`
  (`wsl.exe -d Ubuntu --exec ...`, `-u root` for root without password). The Linux build is for development.
- Never spawn processes with `Command::new` directly – use `ao_core::cmd::{command, run, powershell, linux}`.

## Conventions
- Publish live state with `ctx.hub().publish(topic, json)`; one-off events with `emit`. Skip expensive polling
  when nobody listens (`ctx.hub().receiver_count()`), but keep a slow cadence so AI/automations have fresh data.
- Register every useful operation as an action (`ctx.actions().register(spec("x.y","Do thing").args(..), f)`),
  mark disruptive ones `.danger()`. The AI assistant and automations drive the machine only through actions.
- Log notable events to `ctx.timeline()`. Errors are `ApiError` (JSON).
- Config: `ctx.module_config::<T>("name")` / `save_module_config`.
- Document your endpoints + topic schemas by appending a section to `docs/API.md`, and write TS types to
  `web/src/lib/types/<module>.ts`.

## Building
- Linux: `cargo check -p <your-crate>` / `cargo build` (shared target dir; cargo serializes, be patient).
- Windows: `scripts/build-windows.sh check -p <your-crate>` (rsyncs to the Windows side and runs `cargo.exe`,
  MSVC). Serialized by flock – may wait for others. Windows code MUST pass this.
- Never leave the workspace broken: if `cargo check --workspace` fails because of your crate, fix it first.

## Git
- Commit often, only your own paths: `git add <paths> && git commit -m "..." -- <paths>`.
  If `index.lock` exists, wait a few seconds and retry. Don't push, rebase, or touch others' files; the
  coordinator pushes.

## Safety
- Camera/mic/screen: use real OS capture APIs so hardware LEDs / OS privacy indicators always show. Capture only
  while a viewer is connected; stop immediately when the last viewer leaves. Toast on the PC + timeline entry.
- No credential scraping. AI goes through the official `agy` CLI.
