#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
//! AlwaysOn agent – the always-running half of AlwaysOn.
//!
//! `alwayson`            run the agent (what the login task / LaunchAgent starts)
//! `alwayson install`    register to start at login (Task Scheduler / LaunchAgent / systemd --user)
//! `alwayson uninstall`  remove the login entry
//! `alwayson pair`       print a one-time pairing code + QR for a new phone
//! `alwayson devices`    list paired devices
//! `alwayson status`     is the agent running? where?

mod auth;
mod install;
mod multi;
mod notifier;
mod push;
mod server;
mod timeline_ext;
mod web;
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
        tokio::spawn(auth::stale_loop(ctx.clone()));
        auth::register_actions(&ctx);
        push::start(&ctx);

        ctx.timeline().info("agent", format!("AlwaysOn agent started on {}", ao_core::os::hostname()));
        server::serve(ctx).await
    })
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
