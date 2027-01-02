#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
//! AlwaysOn agent – the always-running half of AlwaysOn.
//!
//! `alwayson`            run the agent (what the login task / LaunchAgent starts)
//! `alwayson install`    register to start at login (Task Scheduler / LaunchAgent / systemd --user)
//! `alwayson uninstall`  remove the login entry
//! `alwayson pair`       print a one-time pairing code + QR for a new phone
//! `alwayson devices`    list paired devices
//! `alwayson status`     is the agent running? where?

#[cfg(test)]
mod test_data;
mod account_defaults;
mod accounts;
mod auth;
mod tokens;
mod coffeebean;
mod mail;
mod cpx;
mod inbox;
pub mod insomnia;
mod saltstraw;
mod stats;
mod install;
mod multi;
mod notifier;
#[cfg(target_os = "macos")]
mod mac_permissions;
mod push;
mod server;
mod timeline_ext;
mod web;
mod workflow;
mod ws;

use ao_core::paths::Paths;
use ao_core::Ctx;
use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(name = "alwayson", version, about = "AlwaysOn companion agent")]
struct Cli {
    #[command(subcommand)]
    cmd: Option<Cmd>,
}

#[derive(Subcommand)]
enum Cmd {
    #[cfg(target_os = "macos")]
    #[command(hide = true)]
    FanHelper { minutes: u64 },
    /// Run the agent in the foreground (default).
    Run {
        /// Override port from config.toml.
        #[arg(long)]
        port: Option<u16>,
    },
    /// Start automatically at login.
    Install {
        /// Windows: run with highest privileges (needed for silent winget upgrades / fan control).
        #[arg(long, default_value_t = true)]
        elevated: bool,
    },
    /// Remove the login entry.
    Uninstall,
    /// Create a one-time pairing code (valid 10 minutes).
    Pair,
    /// List paired devices.
    Devices,
    /// Show whether the agent is running.
    Status,
}

fn attach_console() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    #[cfg(target_os = "macos")]
    if let Some(Cmd::FanHelper { minutes }) = &cli.cmd {
        return ao_system::fan_helper(*minutes).map_err(anyhow::Error::msg);
    }
    let paths = Paths::discover();
    match cli.cmd {
        None | Some(Cmd::Run { .. }) => {
            let port = match cli.cmd {
                Some(Cmd::Run { port }) => port,
                _ => None,
            };
            run(paths, port)
        }
        Some(cmd) => {
            attach_console();
            match cmd {
                #[cfg(target_os = "macos")]
                Cmd::FanHelper { .. } => unreachable!(),
                Cmd::Install { elevated } => install::install(elevated),
                Cmd::Uninstall => install::uninstall(),
                Cmd::Pair => auth::cli_pair(&paths),
                Cmd::Devices => auth::cli_devices(&paths),
                Cmd::Status => install::status(&paths),
                Cmd::Run { .. } => unreachable!(),
            }
        }
    }
}

fn run(paths: Paths, port: Option<u16>) -> anyhow::Result<()> {
    let _guard = init_logging(&paths);
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().worker_threads(4).build()?;
    rt.block_on(async move {
        let ctx = Ctx::new(paths);
        if let Some(p) = port {
            ctx.update_config(|c| c.port = p).ok();
        }
        ctx.set_notifier(std::sync::Arc::new(notifier::DesktopNotifier));
        ctx.set_cap("wsl", ctx.config().wsl.enabled);

        // Modules: register actions + spawn background collectors.
        ao_system::start(ctx.clone()).await;
        ao_desktop::start(ctx.clone()).await;
        ao_miner::start(ctx.clone()).await;
        ao_packages::start(ctx.clone()).await;
        ao_extras::start(ctx.clone()).await;
        ao_ai::start(ctx.clone()).await;
        #[cfg(target_os = "macos")]
        start_tailscale_autoconnect();
        tokio::spawn(auth::stale_loop(ctx.clone()));
        auth::register_actions(&ctx);
        push::start(&ctx);

        ctx.timeline().info("agent", format!("AlwaysOn agent started on {}", ao_core::os::hostname()));
        server::serve(ctx).await
    })
}

/// Tailscale's macOS app starts its backend at login, but it can come up a few
/// seconds after the AlwaysOn LaunchAgent. Give the backend a short window to
/// appear, then ask the CLI to restore the signed-in connection.
#[cfg(target_os = "macos")]
fn start_tailscale_autoconnect() {
    tokio::spawn(async move {
        let bin = if ao_core::cmd::which("tailscale") {
            Some("tailscale".to_string())
        } else {
            [
                "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
                "/opt/homebrew/bin/tailscale",
                "/usr/local/bin/tailscale",
            ]
            .into_iter()
            .find(|path| std::path::Path::new(path).is_file())
            .map(str::to_string)
        };
        let Some(bin) = bin else {
            tracing::debug!("Tailscale CLI not found, skipping macOS auto-connect");
            return;
        };

        for attempt in 0..8 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            } else {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            }
            let out = ao_core::cmd::run(&bin, &["up"], std::time::Duration::from_secs(20)).await;
            if out.ok() {
                tracing::info!("Tailscale connected at macOS startup");
                return;
            }
            tracing::debug!(attempt = attempt + 1, error = %out.stderr.trim(), "Tailscale startup connection not ready");
        }
        tracing::warn!("Tailscale was not connected at macOS startup");
    });
}

fn init_logging(paths: &Paths) -> tracing_appender::non_blocking::WorkerGuard {
    use tracing_subscriber::{fmt, prelude::*, EnvFilter};
    let appender = tracing_appender::rolling::daily(paths.log_dir(), "agent.log");
    let (nb, guard) = tracing_appender::non_blocking(appender);
    let filter = EnvFilter::try_from_env("ALWAYSON_LOG").unwrap_or_else(|_| EnvFilter::new("info,hyper=warn,reqwest=warn"));
    tracing_subscriber::registry()
        .with(filter)
        .with(fmt::layer().with_writer(nb).with_ansi(false))
        .with(fmt::layer().with_writer(std::io::stderr))
        .init();
    guard
}
