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
        let home = dirs_home();
        let plist = home.join("Library/LaunchAgents/com.alwayson.agent.plist");
        std::fs::create_dir_all(plist.parent().unwrap())?;
        std::fs::write(
            &plist,
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.alwayson.agent</string>
  <key>ProgramArguments</key><array><string>{exe}</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>"#
            ),
        )?;
        let _ = std::process::Command::new("launchctl").args(["unload", "-w"]).arg(&plist).status();
        std::process::Command::new("launchctl").args(["load", "-w"]).arg(&plist).status()?;
        println!("Installed LaunchAgent {}", plist.display());
        return Ok(());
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
    {
        let plist = dirs_home().join("Library/LaunchAgents/com.alwayson.agent.plist");
        let _ = std::process::Command::new("launchctl").args(["unload", "-w"]).arg(&plist).status();
        let _ = std::fs::remove_file(plist);
        println!("Removed LaunchAgent.");
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("systemctl").args(["--user", "disable", "--now", "alwayson"]).status();
        let _ = std::fs::remove_file(dirs_home().join(".config/systemd/user/alwayson.service"));
        println!("Removed systemd unit.");
    }
    Ok(())
}

#[cfg(not(windows))]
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
