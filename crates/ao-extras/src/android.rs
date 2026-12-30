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
    ini.push_str("\nhw.keyboard=yes\nhw.keyboard.lid=yes\n");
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
    if req.install_salt_straw {
        let _ = Command::new(tool("emulator/emulator"))
            .args([
                "-avd",
                &i.avd,
                "-port",
                &i.port.to_string(),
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
            i.salt_straw_installed = install_salt_straw(&serial);
            if !i.salt_straw_installed {
                delete_avd(&i.avd, Some(&serial));
                return Err(ApiError::internal(
                    "Salt & Straw APKs were not found or could not be installed",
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
fn install_salt_straw(serial: &str) -> bool {
    let Some(apks) = salt_apks() else {
        return false;
    };
    let mut args = vec!["-s", serial, "install-multiple", "-r"];
    args.extend(apks.iter().map(String::as_str));
    Command::new(tool("platform-tools/adb"))
        .args(args)
        .output()
        .map(|x| x.status.success())
        .unwrap_or(false)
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
    start_instance(&ctx, id, false).map(Json)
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
        .route("/android/instances/{id}/input", post(input))
}
pub fn start(_ctx: &Ctx) {}
