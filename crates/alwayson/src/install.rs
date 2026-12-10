//! Start-at-login registration.
//!
//! * Windows: Task Scheduler task "AlwaysOn" (ONLOGON, optional highest privileges, hidden).
//! * macOS:   ~/Library/LaunchAgents/com.alwayson.agent.plist (RunAtLoad + KeepAlive).
//! * Linux:   ~/.config/systemd/user/alwayson.service.

use ao_core::paths::Paths;

const TASK: &str = "AlwaysOn";

pub fn install(elevated: bool) -> anyhow::Result<()> {
    let exe = std::env::current_exe()?;
    let exe = exe.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        // Wrapped in a small XML so we can disable battery stop / time limit (schtasks flags can't).
        let user = std::env::var("USERDOMAIN").map(|d| format!("{d}\\")).unwrap_or_default() + &std::env::var("USERNAME").unwrap_or_default();
        let level = if elevated { "HighestAvailable" } else { "LeastPrivilege" };
        let xml = format!(
            r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>AlwaysOn companion agent (powers the AlwaysOn phone app)</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>{user}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>{user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>{level}</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>6</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author"><Exec><Command>"{exe}"</Command><Arguments>run</Arguments></Exec></Actions>
</Task>"#
        );
        let path = std::env::temp_dir().join("alwayson-task.xml");
        let utf16: Vec<u8> = std::iter::once(0xFEFFu16).chain(xml.encode_utf16()).flat_map(|u| u.to_le_bytes()).collect();
        std::fs::write(&path, utf16)?;
        let st = ao_core::cmd::std_command("schtasks.exe")
            .args(["/Create", "/F", "/TN", TASK, "/XML"])
            .arg(&path)
            .status()?;
        let _ = std::fs::remove_file(&path);
        if !st.success() {
            anyhow::bail!("schtasks failed (run from an elevated terminal when using --elevated)");
        }
        let _ = ao_core::cmd::std_command("schtasks.exe").args(["/Run", "/TN", TASK]).status();
        println!("Installed: AlwaysOn starts at login{}.", if elevated { " (highest privileges)" } else { "" });
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = elevated;
        macos::install(&exe)
    }
    #[cfg(target_os = "linux")]
    {
        let _ = elevated;
        let home = dirs_home();
        let unit = home.join(".config/systemd/user/alwayson.service");
        std::fs::create_dir_all(unit.parent().unwrap())?;
        std::fs::write(
            &unit,
            format!("[Unit]\nDescription=AlwaysOn agent\n\n[Service]\nExecStart={exe} run\nRestart=always\nRestartSec=5\n\n[Install]\nWantedBy=default.target\n"),
        )?;
        std::process::Command::new("systemctl").args(["--user", "daemon-reload"]).status()?;
        std::process::Command::new("systemctl").args(["--user", "enable", "--now", "alwayson"]).status()?;
        println!("Installed systemd user unit {}", unit.display());
        Ok(())
    }
}

pub fn uninstall() -> anyhow::Result<()> {
    #[cfg(windows)]
    {
        let _ = ao_core::cmd::std_command("schtasks.exe").args(["/End", "/TN", TASK]).status();
        ao_core::cmd::std_command("schtasks.exe").args(["/Delete", "/F", "/TN", TASK]).status()?;
        println!("Removed login task.");
    }
    #[cfg(target_os = "macos")]
    macos::uninstall();
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("systemctl").args(["--user", "disable", "--now", "alwayson"]).status();
        let _ = std::fs::remove_file(dirs_home().join(".config/systemd/user/alwayson.service"));
        println!("Removed systemd unit.");
    }
    Ok(())
}

#[cfg(not(windows))]
#[cfg(target_os = "macos")]
mod macos {
    //! LaunchAgent in the GUI session (`gui/<uid>`), so TCC prompts (camera, mic, screen recording,
    //! accessibility) can appear and the menu-bar privacy indicators work.
    use super::dirs_home;
    use ao_core::cmd::std_command;
    use std::path::{Path, PathBuf};

    pub const LABEL: &str = "com.alwayson.agent";

    pub fn plist_path() -> PathBuf {
        dirs_home().join("Library/LaunchAgents").join(format!("{LABEL}.plist"))
    }

    fn xml_escape(s: &str) -> String {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    }

    /// The agent's LaunchAgent property list.
    pub fn plist_xml(exe: &str, home: &Path) -> String {
        let logs = home.join("Library/Logs/AlwaysOn");
        let h = home.to_string_lossy();
        // launchd starts agents with PATH=/usr/bin:/bin:/usr/sbin:/sbin; add Homebrew, cargo, ~/.local/bin
        // so brew / mas / blueutil / tailscale / agy are found.
        let path = format!("{h}/.local/bin:{h}/.cargo/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin");
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key><array><string>{exe}</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>{path}</string></dict>
  <key>StandardOutPath</key><string>{out}</string>
  <key>StandardErrorPath</key><string>{err}</string>
</dict></plist>
"#,
            exe = xml_escape(exe),
            path = xml_escape(&path),
            out = xml_escape(&logs.join("agent.out.log").to_string_lossy()),
            err = xml_escape(&logs.join("agent.err.log").to_string_lossy()),
        )
    }

    fn domain() -> String {
        format!("gui/{}", unsafe { libc_getuid() })
    }

    extern "C" {
        #[link_name = "getuid"]
        fn libc_getuid() -> u32;
    }

    fn launchctl(args: &[&str]) -> bool {
        std_command("/bin/launchctl").args(args).status().map(|s| s.success()).unwrap_or(false)
    }

    pub fn install(exe: &str) -> anyhow::Result<()> {
        let home = dirs_home();
        let plist = plist_path();
        std::fs::create_dir_all(plist.parent().unwrap())?;
        std::fs::create_dir_all(home.join("Library/Logs/AlwaysOn"))?;
        std::fs::write(&plist, plist_xml(exe, &home))?;
        let p = plist.to_string_lossy().to_string();
        let domain = domain();
        // Replace a running instance, then load into the GUI session.
        let _ = std_command("/bin/launchctl").args(["bootout", &format!("{domain}/{LABEL}")]).stderr(std::process::Stdio::null()).status();
        if !launchctl(&["bootstrap", &domain, &p]) && !launchctl(&["load", "-w", &p]) {
            anyhow::bail!("launchctl could not load {p}");
        }
        let _ = launchctl(&["enable", &format!("{domain}/{LABEL}")]);
        println!("Installed LaunchAgent {p}");
        println!("Logs: {}", home.join("Library/Logs/AlwaysOn").display());
        if exe.contains("/target/debug/") {
            println!("Note: this registers the debug build at {exe}; install a release build (cargo build --release) for daily use.");
        }
        println!("macOS asks for Camera, Microphone, Screen Recording, Accessibility and Automation the first time each is used.");
        Ok(())
    }

    pub fn uninstall() {
        let plist = plist_path();
        let domain = domain();
        if !launchctl(&["bootout", &format!("{domain}/{LABEL}")]) {
            let _ = launchctl(&["unload", "-w", &plist.to_string_lossy()]);
        }
        let _ = std::fs::remove_file(plist);
        println!("Removed LaunchAgent.");
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn plist_is_escaped_and_complete() {
            let p = super::plist_xml("/Apps/A&B/alwayson", std::path::Path::new("/Users/me"));
            assert!(p.contains("<string>/Apps/A&amp;B/alwayson</string><string>run</string>"));
            assert!(p.contains("<key>ProcessType</key><string>Interactive</string>"));
            assert!(p.contains("/Users/me/Library/Logs/AlwaysOn/agent.err.log"));
            assert!(p.contains("/opt/homebrew/bin"));
        }
    }
}

fn dirs_home() -> std::path::PathBuf {
    std::env::var_os("HOME").map(Into::into).unwrap_or_else(|| ".".into())
}

pub fn status(paths: &Paths) -> anyhow::Result<()> {
    let cfg = ao_core::config::Config::load(&paths.config_file());
    let addr = format!("127.0.0.1:{}", cfg.port);
    let running = std::net::TcpStream::connect_timeout(&addr.parse()?, std::time::Duration::from_millis(500)).is_ok();
    println!("Data dir: {}", paths.data.display());
    println!("Agent:    {}", if running { format!("running on port {}", cfg.port) } else { "not running".into() });
    Ok(())
}
