//! Persistent Android emulator instances for AlwaysOn.
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::Response;
use axum::routing::{delete, get as route_get, post};
use axum::Json;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, OnceLock};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::time::Duration;
use chrono::Timelike;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Instance {
    pub id: String,
    pub name: String,
    pub avd: String,
    #[serde(default)]
    pub serial: Option<String>,
    #[serde(default)]
    pub port: u16,
    pub android_id: String,
    pub created_ms: i64,
    pub running: bool,
    pub salt_straw_installed: bool,
}
#[derive(Debug, Deserialize, Default)]
pub struct CreateReq {
    pub name: Option<String>,
    #[serde(default = "default_install")]
    pub install_salt_straw: bool,
}
fn default_install() -> bool {
    true
}
#[derive(Debug, Deserialize)]
pub struct InputReq {
    pub kind: String,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub end_x: Option<i32>,
    pub end_y: Option<i32>,
    pub ms: Option<u32>,
    pub text: Option<String>,
    pub key: Option<String>,
}
struct Store {
    file: PathBuf,
    instances: Mutex<HashMap<String, Instance>>,
}
static STORE: OnceLock<Arc<Store>> = OnceLock::new();
static RESETTING: AtomicBool = AtomicBool::new(false);
static LAST_ACTIVITY: AtomicI64 = AtomicI64::new(0);
static INSTANCE_ACTIVITY: OnceLock<parking_lot::Mutex<HashMap<String, i64>>> = OnceLock::new();
static WARM_INSTANCE: OnceLock<parking_lot::Mutex<Option<String>>> = OnceLock::new();
static LAST_AUTO_RESET: OnceLock<parking_lot::Mutex<String>> = OnceLock::new();
fn store(ctx: &Ctx) -> Arc<Store> {
    STORE
        .get_or_init(|| {
            let file = ctx.paths().sub("android").join("instances.json");
            let instances = std::fs::read_to_string(&file)
                .ok()
                .and_then(|x| serde_json::from_str(&x).ok())
                .unwrap_or_default();
            Arc::new(Store {
                file,
                instances: Mutex::new(instances),
            })
        })
        .clone()
}
fn save(s: &Store) -> ApiResult<()> {
    let tmp = s.file.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(&*s.instances.lock())?)?;
    std::fs::rename(tmp, &s.file)?;
    Ok(())
}
fn tool(n: &str) -> String {
    std::env::var("ANDROID_SDK_ROOT")
        .unwrap_or_else(|_| "/opt/homebrew/share/android-commandlinetools".into())
        + "/"
        + n
}
fn avd_path(avd: &str) -> Option<PathBuf> {
    dirs::home_dir().map(|home| home.join(".android/avd").join(format!("{avd}.avd")))
}
/// Stop an emulator and remove every AVD file left behind by avdmanager.
/// The Salt & Straw runner uses this same cleanup strategy because avdmanager
/// can leave the .avd directory or the companion .ini after a failed shutdown.
fn delete_avd(avd: &str, serial: Option<&str>) {
    if let Some(serial) = serial {
        let _ = adb(serial, &["emu", "kill"]);
    }
    // Give the emulator a moment to release its userdata lock before deleting.
    let emulator_pids = || {
        Command::new("ps")
            .args(["-axo", "pid=,command="])
            .output()
            .map(|out| {
                String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .filter(|line| {
                        line.contains("emulator") && line.contains("-avd") && line.contains(avd)
                    })
                    .filter_map(|line| {
                        line.split_whitespace()
                            .next()
                            .and_then(|pid| pid.parse::<u32>().ok())
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };
    // `adb emu kill` normally ends the process. If it does not, terminate the
    // exact emulator command before asking avdmanager to remove its userdata.
    for _ in 0..15 {
        if emulator_pids().is_empty() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    let pids = emulator_pids();
    for pid in &pids {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status();
    }
    if !pids.is_empty() {
        std::thread::sleep(std::time::Duration::from_secs(2));
    }
    for pid in emulator_pids() {
        let _ = Command::new("kill")
            .args(["-KILL", &pid.to_string()])
            .status();
    }
    let _ = Command::new(tool("cmdline-tools/latest/bin/avdmanager"))
        .args(["delete", "avd", "--name", avd])
        .output();
    if let Some(path) = avd_path(avd) {
        let _ = std::fs::remove_dir_all(&path);
        let _ = std::fs::remove_file(path.with_extension("ini"));
    }
}
fn adb(serial: &str, args: &[&str]) -> std::io::Result<std::process::Output> {
    Command::new(tool("platform-tools/adb"))
        .args(["-s", serial])
        .args(args)
        .output()
}
fn activity() { LAST_ACTIVITY.store(now_ms(), Ordering::Relaxed); }
fn instance_activity(id: &str) {
    activity();
    INSTANCE_ACTIVITY.get_or_init(Default::default).lock().insert(id.to_owned(), now_ms());
}

const TEMPLATE_PACKAGES: [&str; 4] = [
    "com.coffeebean.apps.production",
    "com.thanx.saltandstraw",
    "com.mobilerun.portal",
    "com.insomniacookies.insomnia",
];

fn installer_candidates(package: &str) -> Vec<PathBuf> {
    let key = package.replace('.', "_").to_uppercase() + "_APK";
    let mut out = std::env::var_os(&key).map(PathBuf::from).into_iter().collect::<Vec<_>>();
    if let Some(home) = dirs::home_dir() {
        let dirs = [home.join("Downloads"), home.join("LocalWorkspaces/AlwaysOn/artifacts"), home.join("Library/Application Support/AlwaysOn/android/templates")];
        for dir in dirs {
            if let Ok(entries) = std::fs::read_dir(dir) {
                let mut paths = Vec::new();
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() { if let Ok(children) = std::fs::read_dir(p) { paths.extend(children.flatten().map(|e| e.path())); } }
                    else { paths.push(p); }
                }
                out.extend(paths.into_iter().filter(|p| {
                    p.extension().is_some_and(|x| matches!(x.to_string_lossy().to_ascii_lowercase().as_str(), "apk" | "xapk" | "apkm" | "zip"))
                        && p.file_name().is_some_and(|n| n.to_string_lossy().to_ascii_lowercase().contains(&package.split('.').next().unwrap_or(package)))
                }));
            }
        }
    }
    out
}

fn apk_package(path: &std::path::Path) -> Option<String> {
    let tool = if PathBuf::from(tool("build-tools/35.0.0/aapt")).exists() { tool("build-tools/35.0.0/aapt") } else { "aapt".into() };
    Command::new(tool).args(["dump", "badging", &path.to_string_lossy()]).output().ok().and_then(|o| {
        let text = String::from_utf8_lossy(&o.stdout);
        text.lines().find_map(|l| l.strip_prefix("package: name='")).and_then(|x| x.split('\'').next()).map(str::to_owned)
    })
}

fn verify_insomnia_assetlinks(apk: &std::path::Path) -> bool {
    let cert = Command::new(tool("build-tools/35.0.0/apksigner")).args(["verify", "--print-certs", &apk.to_string_lossy()]).output().ok();
    let Some(cert) = cert else { return false; };
    let cert = String::from_utf8_lossy(&cert.stdout);
    let links = Command::new("curl").args(["-fsSL", "https://insomniacookies.com/.well-known/assetlinks.json"]).output().ok();
    let Some(links) = links else { return false; };
    let links = String::from_utf8_lossy(&links.stdout);
    cert.lines().find_map(|line| line.strip_prefix("Signer #1 certificate SHA-256 digest: ")).is_some_and(|digest| {
        let normalized = digest.to_ascii_uppercase().replace(':', "");
        links.to_ascii_uppercase().replace(':', "").contains(&normalized)
    })
}

fn template_installers() -> ApiResult<Vec<PathBuf>> {
    let mut result = Vec::new();
    for package in TEMPLATE_PACKAGES {
        let path = installer_candidates(package).into_iter().find(|p| apk_package(p).as_deref() == Some(package) && (package != "com.insomniacookies.insomnia" || verify_insomnia_assetlinks(p))).ok_or_else(|| ApiError::bad(format!("Missing, invalid, or unsigned installer for {package}")))?;
        result.push(path);
    }
    Ok(result)
}

fn install_templates(serial: &str, installers: &[PathBuf]) -> bool {
    installers.iter().enumerate().all(|(index, apk)| {
        let package = TEMPLATE_PACKAGES[index];
        let mut apks = vec![apk.clone()];
        if package == "com.thanx.saltandstraw" {
            if let Some(splits) = salt_apks() { apks = splits.into_iter().map(PathBuf::from).collect(); }
        } else if package == "com.coffeebean.apps.production" {
            if let Ok(entries) = std::fs::read_dir(apk.parent().unwrap_or_else(|| std::path::Path::new("."))) {
                apks.extend(entries.flatten().map(|e| e.path()).filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("config.") && p.extension().is_some_and(|x| x == "apk"))));
            }
        }
        let mut args = vec!["-s", serial, "install-multiple", "-r"];
        let paths = apks.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>();
        args.extend(paths.iter().map(String::as_str));
        Command::new(tool("platform-tools/adb")).args(args).output().is_ok_and(|o| o.status.success())
    })
        && TEMPLATE_PACKAGES.iter().all(|package| adb(serial, &["shell", "pm", "path", package]).is_ok_and(|o| o.status.success() && !o.stdout.is_empty()))
}

fn reset_instance_blocking(ctx: &Ctx, id: &str, confirmation: &str) -> ApiResult<Instance> {
    if confirmation != "RESET_DEVICE_DATA" { return Err(ApiError::bad("Explicit confirmation RESET_DEVICE_DATA is required")); }
    if RESETTING.swap(true, Ordering::AcqRel) { return Err(ApiError::Conflict("Android reset already in progress".into())); }
    let result = (|| {
        let installers = template_installers()?;
        let s = store(ctx);
        let mut i = find_instance(&s, id)?;
        if let Some(serial) = i.serial.as_deref() { let _ = adb(serial, &["emu", "kill"]); }
        i.running = false; i.serial = None;
        s.instances.lock().insert(id.to_owned(), i.clone()); save(&s)?;
        let mut emulator = Command::new(tool("emulator/emulator"));
        emulator.args(["-avd", &i.avd, "-port", &i.port.to_string(), "-wipe-data", "-no-snapshot", "-no-boot-anim", "-no-audio", "-gpu", "swiftshader_indirect"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
        let _ = &mut emulator;
        let serial = find_serial(&i.avd).ok_or_else(|| ApiError::internal("Reset emulator did not become ready"))?;
        if !install_templates(&serial, &installers) { return Err(ApiError::internal("Clean template installation failed")); }
        i.serial = Some(serial.clone()); i.running = true; i.android_id = set_android_identity(&serial); i.salt_straw_installed = true;
        s.instances.lock().insert(id.to_owned(), i.clone()); save(&s)?;
        Ok(i)
    })();
    RESETTING.store(false, Ordering::Release);
    result
}
fn find_instance(s: &Store, id: &str) -> ApiResult<Instance> {
    s.instances
        .lock()
        .get(id)
        .cloned()
        .ok_or_else(|| ApiError::NotFound(format!("android instance {id}")))
}
fn choose_port() -> u16 {
    (5554..5650)
        .step_by(2)
        .find(|port| std::net::TcpListener::bind(("127.0.0.1", *port)).is_ok())
        .unwrap_or_else(|| 5554)
}
fn device_id(serial: &str) -> String {
    adb(
        serial,
        &["shell", "settings", "get", "secure", "android_id"],
    )
    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
    .unwrap_or_default()
}
fn set_android_identity(serial: &str) -> String {
    let id = uuid::Uuid::new_v4().simple().to_string()[..16].to_owned();
    let _ = adb(
        serial,
        &["shell", "settings", "put", "secure", "android_id", &id],
    );
    id
}
fn matches_avd(i: &Instance) -> bool {
    i.serial.as_ref().is_some_and(|serial| {
        adb(serial, &["emu", "avd", "name"]).is_ok_and(|o| {
            String::from_utf8_lossy(&o.stdout).lines().next() == Some(i.avd.as_str())
        })
    })
}
async fn list(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let s = store(&ctx);
    let mut items = s.instances.lock().values().cloned().collect::<Vec<_>>();
    for i in &mut items {
        i.running = matches_avd(i);
        if i.running {
            i.android_id = device_id(i.serial.as_deref().unwrap());
        }
    }
    items.sort_by_key(|i| i.created_ms);
    Ok(Json(json!({"instances": items})))
}
async fn create(State(ctx): State<Ctx>, Json(req): Json<CreateReq>) -> ApiResult<Json<Instance>> {
    if !cfg!(any(target_os = "macos", target_os = "linux")) {
        return Err(ApiError::unsupported("Android emulators"));
    }
    let s = store(&ctx);
    let id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
    let avd = format!("alwayson_android_{id}");
    let android_id = String::new();
    let home = dirs::home_dir().ok_or_else(|| ApiError::internal("home directory unavailable"))?;
    let image = std::env::var("ALWAYSON_ANDROID_SYSTEM_IMAGE")
        .unwrap_or_else(|_| "system-images;android-35;google_apis;arm64-v8a".into());
    let mut child = Command::new(tool("cmdline-tools/latest/bin/avdmanager"))
        .args([
            "create",
            "avd",
            "--name",
            &avd,
            "--package",
            &image,
            "--device",
            "pixel_2",
            "--force",
        ])
        .stdin(Stdio::piped())
        .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        let _ = stdin.write_all(b"no\n");
    }
    let out = child.wait_with_output()?;
    if !out.status.success() {
        return Err(ApiError::bad(
            String::from_utf8_lossy(&out.stderr).to_string(),
        ));
    }
    let config = home
        .join(".android/avd")
        .join(format!("{avd}.avd/config.ini"));
    let mut ini = std::fs::read_to_string(&config).unwrap_or_default();
    // Keep enough persistent userdata for four APKs, app caches, and checkout
    // state. These are sparse files, so the reservation does not consume the
    // full size until Android writes data.
    ini.push_str("\nhw.keyboard=yes\nhw.keyboard.lid=yes\ndisk.dataPartition.size=8G\ndisk.cachePartition.size=512M\nhw.ramSize=3072\nvm.heapSize=512\n");
    std::fs::write(config, ini)?;
    let mut i = Instance {
        id: id.clone(),
        name: req.name.unwrap_or_else(|| format!("Android {}", &id[..4])),
        avd,
        serial: None,
        port: choose_port(),
        android_id,
        created_ms: now_ms(),
        running: false,
        salt_straw_installed: false,
    };
    // Every user-facing simulator is a clean clone of the template device.
    // Keep the request field for API compatibility, but never create an unprovisioned device.
    {
        let installers = template_installers()?;
        let _ = Command::new(tool("emulator/emulator"))
            .args([
                "-avd",
                &i.avd,
                "-port",
                &i.port.to_string(),
                "-no-window",
                "-wipe-data",
                "-no-snapshot",
                "-no-boot-anim",
                "-no-audio",
                "-gpu",
                "swiftshader_indirect",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        // Persist the registration before waiting for Android boot or APK
        // installation. Closing the PWA cannot orphan a newly requested AVD.
        s.instances.lock().insert(id.clone(), i.clone());
        save(&s)?;
        if let Some(serial) = find_serial(&i.avd) {
            i.android_id = set_android_identity(&serial);
            i.serial = Some(serial.clone());
            let _ = adb(
                &serial,
                &[
                    "shell",
                    "settings",
                    "put",
                    "secure",
                    "show_ime_with_hardware_keyboard",
                    "1",
                ],
            );
            let _ = adb(
                &serial,
                &[
                    "shell",
                    "settings",
                    "put",
                    "system",
                    "show_ime_with_hardware_keyboard",
                    "1",
                ],
            );
            i.running = true;
            i.salt_straw_installed = install_templates(&serial, &installers);
            if !i.salt_straw_installed {
                delete_avd(&i.avd, Some(&serial));
                return Err(ApiError::internal(
                    "Android template APKs were not found or could not be installed",
                ));
            }
            launch_salt_straw(&serial);
        } else {
            delete_avd(&i.avd, None);
            return Err(ApiError::internal("Android emulator did not become ready"));
        }
    }
    s.instances.lock().insert(id, i.clone());
    save(&s)?;
    Ok(Json(i))
}
fn find_serial(avd: &str) -> Option<String> {
    for _ in 0..90 {
        if let Ok(out) = Command::new(tool("platform-tools/adb"))
            .arg("devices")
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines().filter(|x| x.ends_with("\tdevice")) {
                if let Some(serial) = line.split('\t').next() {
                    if let Ok(name) = adb(serial, &["emu", "avd", "name"]) {
                        if String::from_utf8_lossy(&name.stdout)
                            .lines()
                            .next()
                            .unwrap_or("")
                            == avd
                            && adb(serial, &["shell", "getprop", "sys.boot_completed"])
                                .is_ok_and(|o| o.stdout.trim_ascii() == b"1")
                        {
                            return Some(serial.into());
                        }
                    }
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    None
}
fn salt_apks() -> Option<Vec<String>> {
    let base = std::env::var("ALWAYSON_SALT_STRAW_APK").ok().map(PathBuf::from)
    .or_else(|| std::env::var("ALWAYSON_SALT_STRAW_APK_DIR").ok().map(PathBuf::from).map(|dir| dir.join("com.thanx.saltandstraw.apk")))
    .or_else(|| dirs::home_dir().map(|home| home.join("Library/Application Support/AlwaysOn/android/templates/saltandstraw/com.thanx.saltandstraw.apk")))
    .or_else(|| dirs::home_dir().map(|home| home.join("LocalWorkspaces/mitm-proxy-dashboard/artifacts/salt-and-straw/com.thanx.saltandstraw.apk")))?.to_string_lossy().into_owned();
    let p = std::path::PathBuf::from(&base);
    if !p.exists() {
        return None;
    }
    let dir = p.parent()?.to_path_buf();
    let mut files = vec![base];
    for n in ["config.en.apk", "config.arm64_v8a.apk"] {
        let f = dir.join(n);
        if f.exists() {
            files.push(f.to_string_lossy().into());
        }
    }
    Some(files)
}
fn launch_salt_straw(serial: &str) {
    let Ok(out) = adb(
        serial,
        &[
            "shell",
            "cmd",
            "package",
            "resolve-activity",
            "--brief",
            "-a",
            "android.intent.action.MAIN",
            "-c",
            "android.intent.category.LAUNCHER",
            "-p",
            "com.thanx.saltandstraw",
        ],
    ) else {
        return;
    };
    let activity_output = String::from_utf8_lossy(&out.stdout);
    let Some(activity) = activity_output
        .lines()
        .find(|line| line.contains("com.thanx.saltandstraw/"))
    else {
        return;
    };
    let _ = adb(serial, &["shell", "am", "start", "-n", activity]);
}
async fn launch(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Instance>> {
    start_instance(&ctx, id, true).map(Json)
}

pub fn headless_device(ctx: &Ctx, id: String) -> ApiResult<(String, String)> {
    let device = start_instance(ctx, id, true)?;
    let serial = device.serial.ok_or_else(|| ApiError::bad("Android is disconnected"))?;
    Ok((tool("platform-tools/adb"), serial))
}

fn start_instance(ctx: &Ctx, id: String, headless: bool) -> ApiResult<Instance> {
    let s = store(ctx);
    let mut i = find_instance(&s, &id)?;
    if matches_avd(&i) {
        i.running = true;
        return Ok(i);
    }
    let mut emulator = Command::new(tool("emulator/emulator"));
    if headless {
        emulator.arg("-no-window");
    }
    emulator
        .args([
            "-avd",
            &i.avd,
            "-port",
            &i.port.to_string(),
            "-no-window",
            "-no-snapshot",
            "-no-boot-anim",
            "-no-audio",
            "-gpu",
            "swiftshader_indirect",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let serial = find_serial(&i.avd)
        .ok_or_else(|| ApiError::internal("Android emulator did not become ready"))?;
    i.android_id = device_id(&serial);
    i.serial = Some(serial.clone());
    let _ = adb(
        &serial,
        &[
            "shell",
            "settings",
            "put",
            "secure",
            "show_ime_with_hardware_keyboard",
            "1",
        ],
    );
    let _ = adb(
        &serial,
        &[
            "shell",
            "settings",
            "put",
            "system",
            "show_ime_with_hardware_keyboard",
            "1",
        ],
    );
    i.running = true;
    s.instances.lock().insert(id, i.clone());
    save(&s)?;
    Ok(i)
}
async fn stop(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Instance>> {
    let s = store(&ctx);
    let mut i = find_instance(&s, &id)?;
    if matches_avd(&i) {
        let serial = i.serial.as_ref().unwrap();
        let _ = adb(serial, &["emu", "kill"]);
    }
    i.running = false;
    i.serial = None;
    s.instances.lock().insert(id, i.clone());
    save(&s)?;
    Ok(Json(i))
}
async fn remove(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let s = store(&ctx);
    let i = find_instance(&s, &id)?;
    delete_avd(&i.avd, i.serial.as_deref());
    s.instances.lock().remove(&id);
    save(&s)?;
    Ok(Json(json!({"ok":true})))
}
async fn screenshot(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Response> {
    instance_activity(&id);
    let s = store(&ctx);
    let i = find_instance(&s, &id)?;
    if !matches_avd(&i) {
        return Err(ApiError::Conflict("Device disconnected".into()));
    }
    let serial = i
        .serial
        .ok_or_else(|| ApiError::Conflict("instance is not connected".into()))?;
    let out = adb(&serial, &["exec-out", "screencap", "-p"])?;
    if !out.status.success() {
        return Err(ApiError::bad(
            String::from_utf8_lossy(&out.stderr).to_string(),
        ));
    }
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, "image/png")
        .body(out.stdout.into())
        .map_err(ApiError::internal)?)
}
#[derive(Debug, Deserialize)]
struct ResetReq { confirmation: String }
async fn reset(State(ctx): State<Ctx>, Path(id): Path<String>, Json(req): Json<ResetReq>) -> ApiResult<Json<Value>> {
    let c = ctx.clone();
    let result = tokio::task::spawn_blocking(move || reset_instance_blocking(&c, &id, &req.confirmation))
        .await.map_err(ApiError::internal)??;
    Ok(Json(json!({"ok": true, "ready": result.running, "instance": result})))
}

/// A short-lived H.264 stream. Browsers that cannot decode the stream use the PNG endpoint.
/// The child process is tied to the request and therefore leaves no recording on disk.
async fn stream(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Response> {
    activity();
    let s = store(&ctx); let i = find_instance(&s, &id)?;
    let serial = i.serial.ok_or_else(|| ApiError::Conflict("instance is not connected".into()))?;
    let mut adb_child = tokio::process::Command::new(tool("platform-tools/adb"))
        .args(["-s", &serial, "exec-out", "screenrecord", "--output-format=h264", "--size", "540x960", "--bit-rate", "600000", "--time-limit", "30", "-"])
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn()
        .map_err(ApiError::internal)?;
    let mut ffmpeg = tokio::process::Command::new(std::env::var("ALWAYSON_FFMPEG").unwrap_or_else(|_| "/opt/homebrew/bin/ffmpeg".into()))
        .args(["-hide_banner", "-loglevel", "error", "-f", "h264", "-i", "pipe:0", "-vf", "fps=20", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-b:v", "450k", "-maxrate", "600k", "-bufsize", "900k", "-f", "h264", "pipe:1"])
        .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn()
        .map_err(ApiError::internal)?;
    let mut source = adb_child.stdout.take().ok_or_else(|| ApiError::internal("stream unavailable"))?;
    let mut sink = ffmpeg.stdin.take().ok_or_else(|| ApiError::internal("stream unavailable"))?;
    tokio::spawn(async move {
        let _ = tokio::io::copy(&mut source, &mut sink).await;
        drop(sink);
        let _ = adb_child.wait().await;
    });
    let stdout = ffmpeg.stdout.take().ok_or_else(|| ApiError::internal("stream unavailable"))?;
    let stream = tokio_util::io::ReaderStream::new(stdout);
    tokio::spawn(async move { let _ = ffmpeg.wait().await; });
    Ok(Response::builder().header(header::CONTENT_TYPE, "video/h264").body(axum::body::Body::from_stream(stream)).map_err(ApiError::internal)?)
}
async fn input(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
    Json(req): Json<InputReq>,
) -> ApiResult<Json<Value>> {
    let s = store(&ctx);
    let i = find_instance(&s, &id)?;
    if !matches_avd(&i) {
        return Err(ApiError::Conflict("Device disconnected".into()));
    }
    instance_activity(&id);
    let serial = i
        .serial
        .ok_or_else(|| ApiError::Conflict("instance is not connected".into()))?;
    let args: Vec<String> = match req.kind.as_str() {
        "swipe" => vec![
            "shell".into(),
            "input".into(),
            "swipe".into(),
            req.x.unwrap_or_default().to_string(),
            req.y.unwrap_or_default().to_string(),
            req.end_x.unwrap_or_default().to_string(),
            req.end_y.unwrap_or_default().to_string(),
            req.ms.unwrap_or(250).clamp(50, 3000).to_string(),
        ],
        "tap" => vec![
            "shell".into(),
            "input".into(),
            "tap".into(),
            req.x.unwrap_or(0).to_string(),
            req.y.unwrap_or(0).to_string(),
        ],
        "text" => vec![
            "shell".into(),
            "input".into(),
            "text".into(),
            format!(
                "'{}'",
                req.text
                    .unwrap_or_default()
                    .replace(' ', "%s")
                    .replace(char::from(39), "'\\''")
            ),
        ],
        "key" => vec![
            "shell".into(),
            "input".into(),
            "keyevent".into(),
            match req.key.as_deref() {
                Some(k @ ("BACK" | "HOME" | "ENTER" | "APP_SWITCH")) => k.to_owned(),
                _ => return Err(ApiError::bad("Unsupported key")),
            },
        ],
        _ => return Err(ApiError::bad("kind must be tap, text, or key")),
    };
    let out = adb(
        &serial,
        &args.iter().map(String::as_str).collect::<Vec<_>>(),
    )?;
    if !out.status.success() {
        return Err(ApiError::bad(
            String::from_utf8_lossy(&out.stderr).to_string(),
        ));
    }
    Ok(Json(json!({"ok":true})))
}
pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/android/instances", route_get(list).post(create))
        .route("/android/instances/{id}/start", post(launch))
        .route("/android/instances/{id}/stop", post(stop))
        .route("/android/instances/{id}", delete(remove))
        .route("/android/instances/{id}/screenshot", route_get(screenshot))
        .route("/android/instances/{id}/stream", route_get(stream))
        .route("/android/instances/{id}/input", post(input))
        .route("/android/instances/{id}/reset", post(reset))
}
pub fn start(ctx: &Ctx) {
    if LAST_ACTIVITY.load(Ordering::Relaxed) == 0 { activity(); }
    // Keep one registered simulator warm in headless mode so closing the PWA
    // does not stop the device. The web UI renders it only while visible.
    let warm = store(ctx).instances.lock().values().min_by_key(|i| i.created_ms).map(|i| i.id.clone());
    if let Some(id) = warm.clone() {
        *WARM_INSTANCE.get_or_init(Default::default).lock() = Some(id.clone());
        let host = ctx.clone();
        tokio::spawn(async move { let _ = tokio::task::spawn_blocking(move || start_instance(&host, id, true)).await; });
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        loop {
            tick.tick().await;
            let now_ms_value = now_ms();
            let activity = INSTANCE_ACTIVITY.get_or_init(Default::default).lock().clone();
            let idle_ids = store(&ctx).instances.lock().values().filter(|i| {
                i.running && WARM_INSTANCE.get_or_init(Default::default).lock().as_deref() != Some(i.id.as_str())
                    && activity.get(&i.id).copied().unwrap_or(i.created_ms) + 30 * 60 * 1000 < now_ms_value
            }).map(|i| i.id.clone()).collect::<Vec<_>>();
            for id in idle_ids {
                if let Ok(mut i) = find_instance(&store(&ctx), &id) {
                    if let Some(serial) = i.serial.as_deref() { let _ = adb(serial, &["emu", "kill"]); }
                    i.running = false; i.serial = None;
                    let s = store(&ctx); s.instances.lock().insert(id, i); let _ = save(&s);
                }
            }
            let now = chrono::Local::now();
            if now.hour() != 4 || now.minute() != 0 || now.second() > 35 || LAST_ACTIVITY.load(Ordering::Relaxed) + 120_000 > now_ms() { continue; }
            let today = now.format("%Y-%m-%d").to_string();
            let state = LAST_AUTO_RESET.get_or_init(|| parking_lot::Mutex::new(String::new()));
            if *state.lock() == today { continue; }
            let ids = store(&ctx).instances.lock().keys().cloned().collect::<Vec<_>>();
            for id in ids { if reset_instance_blocking(&ctx, &id, "RESET_DEVICE_DATA").is_ok() { *state.lock() = today.clone(); } }
        }
    });
}
