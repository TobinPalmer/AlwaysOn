//! Persistent Android emulator instances for AlwaysOn.
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, Query, State};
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

use std::time::Duration;
mod idle;
mod live;
mod notifications;
mod salt_screen;
mod salt_sign_in;
use idle::IdleReset;
pub use salt_screen::{
    coffee_screen, insomnia_screen, salt_card_screen, salt_order_screen, salt_screen, verify_coffee,
    SALT_SCREEN_AVAILABLE,
};
pub use salt_sign_in::SaltSignIn;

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
    #[serde(default)]
    pub last_reset_ms: i64,
    pub created_ms: i64,
    pub running: bool,
    pub salt_straw_installed: bool,
    #[serde(default)]
    pub salt_straw_only: bool,
    #[serde(default)]
    pub idle_reset: IdleReset,
    #[serde(default)]
    pub salt_location_granted: Option<bool>,
    #[serde(default)]
    pub notifications_granted: Option<bool>,
}
#[derive(Debug, Deserialize, Default)]
pub struct CreateReq {
    pub name: Option<String>,
    #[serde(default = "default_install")]
    pub install_salt_straw: bool,
    #[serde(default)]
    pub salt_straw_only: bool,
}
fn default_install() -> bool {
    true
}
#[derive(Debug, Deserialize)]
pub struct InputReq {
    pub kind: String,
    pub expected_reset_ms: Option<i64>,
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
static LIFECYCLE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

static INSTANCE_ACTIVITY: OnceLock<parking_lot::Mutex<HashMap<String, i64>>> = OnceLock::new();

fn store(ctx: &Ctx) -> Arc<Store> {
    STORE
        .get_or_init(|| {
            let file = ctx.paths().sub("android").join("instances.json");
            let mut instances: HashMap<String, Instance> = std::fs::read_to_string(&file)
                .ok()
                .and_then(|x| serde_json::from_str(&x).ok())
                .unwrap_or_default();
            for i in instances.values_mut() {
                i.idle_reset.restore();
            }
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
fn emulator_pids(avd: &str) -> Vec<u32> {
    Command::new("ps")
        .args(["-axo", "pid=,command="])
        .output()
        .map(|out| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter(|line| {
                    let mut args = line.split_whitespace().skip(1);
                    let Some(program) = args.next() else {
                        return false;
                    };
                    let name = std::path::Path::new(program)
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or_default();
                    (name == "emulator" || name.starts_with("qemu-system-"))
                        && args.find(|arg| *arg == "-avd").is_some()
                        && args.next() == Some(avd)
                })
                .filter_map(|line| {
                    line.split_whitespace()
                        .next()
                        .and_then(|pid| pid.parse::<u32>().ok())
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}
/// Stop an emulator and remove every AVD file left behind by avdmanager.
/// The Salt & Straw runner uses this same cleanup strategy because avdmanager
/// can leave the .avd directory or the companion .ini after a failed shutdown.
fn delete_avd(avd: &str, serial: Option<&str>) {
    if let Some(serial) = serial {
        let _ = adb(serial, &["emu", "kill"]);
    }
    // Give the emulator a moment to release its userdata lock before deleting.
    // `adb emu kill` normally ends the process. If it does not, terminate the
    // exact emulator command before asking avdmanager to remove its userdata.
    for _ in 0..15 {
        if emulator_pids(avd).is_empty() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    let pids = emulator_pids(avd);
    for pid in &pids {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status();
    }
    if !pids.is_empty() {
        std::thread::sleep(std::time::Duration::from_secs(2));
    }
    for pid in emulator_pids(avd) {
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
fn instance_activity(id: &str) {
    INSTANCE_ACTIVITY
        .get_or_init(Default::default)
        .lock()
        .insert(id.to_owned(), now_ms());
}

const TEMPLATE_PACKAGES: [&str; 4] = [
    "com.coffeebean.apps.production",
    "com.thanx.saltandstraw",
    "com.mobilerun.portal",
    INSOMNIA_PACKAGE,
];

fn installer_candidates(package: &str) -> Vec<PathBuf> {
    let key = package.replace('.', "_").to_uppercase() + "_APK";
    let mut out = std::env::var_os(&key)
        .map(PathBuf::from)
        .into_iter()
        .collect::<Vec<_>>();
    if let Some(home) = dirs::home_dir() {
        let dirs = [
            home.join("Library/Application Support/AlwaysOn/android/templates"),
            home.join("LocalWorkspaces/AlwaysOn/artifacts"),
            home.join("Downloads"),
        ];
        for dir in dirs {
            if let Ok(entries) = std::fs::read_dir(dir) {
                let mut paths = Vec::new();
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        if let Ok(children) = std::fs::read_dir(p) {
                            paths.extend(children.flatten().map(|e| e.path()));
                        }
                    } else {
                        paths.push(p);
                    }
                }
                out.extend(paths.into_iter().filter(|p| {
                    p.extension().is_some_and(|x| {
                        matches!(
                            x.to_string_lossy().to_ascii_lowercase().as_str(),
                            "apk" | "xapk" | "apkm" | "zip"
                        )
                    }) && p.file_name().is_some_and(|n| {
                        n.to_string_lossy()
                            .to_ascii_lowercase()
                            .contains(&package.split('.').next().unwrap_or(package))
                    })
                }));
            }
        }
    }
    out
}

fn apk_package(path: &std::path::Path) -> Option<String> {
    let tool = if PathBuf::from(tool("build-tools/35.0.0/aapt")).exists() {
        tool("build-tools/35.0.0/aapt")
    } else {
        "aapt".into()
    };
    Command::new(tool)
        .args(["dump", "badging", &path.to_string_lossy()])
        .output()
        .ok()
        .and_then(|o| {
            let text = String::from_utf8_lossy(&o.stdout);
            text.lines()
                .find_map(|l| l.strip_prefix("package: name='"))
                .and_then(|x| x.split('\'').next())
                .map(str::to_owned)
        })
}

fn verify_insomnia_assetlinks(apk: &std::path::Path) -> bool {
    let cert = Command::new(tool("build-tools/35.0.0/apksigner"))
        .args(["verify", "--print-certs", &apk.to_string_lossy()])
        .output()
        .ok();
    let Some(cert) = cert.filter(|o| o.status.success()) else {
        return false;
    };
    let cert = String::from_utf8_lossy(&cert.stdout);
    let links = Command::new("curl")
        .args([
            "-fsSL",
            "--max-time",
            "10",
            "https://insomniacookies.com/.well-known/assetlinks.json",
        ])
        .output()
        .ok();
    let Some(links) = links else {
        return false;
    };
    let links = String::from_utf8_lossy(&links.stdout);
    cert.lines()
        .find_map(|line| line.strip_prefix("Signer #1 certificate SHA-256 digest: "))
        .is_some_and(|digest| {
            let normalized = digest.to_ascii_uppercase().replace(':', "");
            links
                .to_ascii_uppercase()
                .replace(':', "")
                .contains(&normalized)
        })
}

fn template_installers(salt_only: bool) -> ApiResult<Vec<PathBuf>> {
    if salt_only {
        let paths = salt_apks().ok_or_else(|| {
            ApiError::bad("Add the Salt & Straw APK to the Android templates folder first.")
        })?;
        if apk_package(std::path::Path::new(&paths[0])).as_deref() != Some("com.thanx.saltandstraw")
        {
            return Err(ApiError::bad("Invalid Salt & Straw APK"));
        }
        return Ok(vec![PathBuf::from(&paths[0])]);
    }
    let mut result = Vec::new();
    for package in TEMPLATE_PACKAGES {
        let path = installer_candidates(package)
            .into_iter()
            .find(|p| {
                apk_package(p).as_deref() == Some(package)
                    && (package != "com.insomniacookies.insomnia" || verify_insomnia_assetlinks(p))
            })
            .ok_or_else(|| {
                ApiError::bad(format!(
                    "Missing, invalid, or unsigned installer for {package}"
                ))
            })?;
        result.push(path);
    }
    Ok(result)
}

fn install_templates(serial: &str, installers: &[PathBuf]) -> bool {
    let packages = if installers.len() == 1 {
        &TEMPLATE_PACKAGES[1..2]
    } else {
        &TEMPLATE_PACKAGES[..]
    };
    installers.iter().zip(packages).all(|(apk, &package)| {
        let mut apks = vec![apk.clone()];
        if package == "com.thanx.saltandstraw" {
            if let Some(splits) = salt_apks() {
                apks = splits.into_iter().map(PathBuf::from).collect();
            }
        } else if package == "com.coffeebean.apps.production" {
            if let Ok(entries) =
                std::fs::read_dir(apk.parent().unwrap_or_else(|| std::path::Path::new(".")))
            {
                apks.extend(entries.flatten().map(|e| e.path()).filter(|p| {
                    p.file_name().is_some_and(|n| {
                        n.to_string_lossy().starts_with("config.")
                            && p.extension().is_some_and(|x| x == "apk")
                    })
                }));
            }
        }
        let mut args = vec!["-s", serial, "install-multiple", "-r"];
        let paths = apks
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        args.extend(paths.iter().map(String::as_str));
        Command::new(tool("platform-tools/adb"))
            .args(args)
            .output()
            .is_ok_and(|o| o.status.success())
    }) && packages.iter().all(|package| {
        adb(serial, &["shell", "pm", "path", package])
            .is_ok_and(|o| o.status.success() && !o.stdout.is_empty())
    })
}

// Grant only the foreground permissions declared by the merchant APK.
// Never grant all permissions to the other apps on a shared emulator.
pub const SALT_STRAW_PACKAGE: &str = "com.thanx.saltandstraw";
pub const INSOMNIA_PACKAGE: &str = "com.insomniacookies.insomnia";
pub const COFFEE_BEAN_PACKAGE: &str = "com.coffeebean.apps.production";

fn grant_location(serial: &str, package: &str) -> bool {
    const PERMISSIONS: [&str; 2] = [
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_FINE_LOCATION",
    ];
    PERMISSIONS.iter().all(|permission| {
        adb(serial, &["shell", "pm", "grant", package, permission])
            .is_ok_and(|o| o.status.success())
    }) && adb(serial, &["shell", "dumpsys", "package", package]).is_ok_and(|o| {
        let details = String::from_utf8_lossy(&o.stdout);
        o.status.success()
            && PERMISSIONS
                .iter()
                .all(|p| details.contains(&format!("{p}: granted=true")))
    })
}

fn grant_salt_location(serial: &str) -> bool {
    grant_location(serial, SALT_STRAW_PACKAGE)
}

// Bind gRPC only on loopback with the emulator's per-boot bearer token.
// The phone never receives the discovery file or a local control credential.
fn emulator_command(i: &Instance, wipe: bool) -> Command {
    let mut command = Command::new(tool("emulator/emulator"));
    command.args([
        "-avd",
        &i.avd,
        "-port",
        &i.port.to_string(),
        "-no-window",
        "-grpc",
        &(i.port + 3000).to_string(),
        "-grpc-use-token",
        "-no-snapshot",
        "-no-boot-anim",
        "-no-audio",
        "-gpu",
        "auto",
    ]);
    if wipe {
        command.arg("-wipe-data");
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

fn reset_instance_blocking(
    ctx: &Ctx,
    id: &str,
    confirmation: &str,
    expected_reset: i64,
) -> ApiResult<Instance> {
    if confirmation != "RESET_DEVICE_DATA" {
        return Err(ApiError::bad(
            "Explicit confirmation RESET_DEVICE_DATA is required",
        ));
    }
    let _guard = LIFECYCLE
        .try_lock()
        .map_err(|_| ApiError::Conflict("Android is busy".into()))?;
    let s = store(ctx);
    let i = find_instance(&s, id)?;
    if i.last_reset_ms != expected_reset {
        return Err(ApiError::Conflict(
            "Device already reset. Refresh the device list.".into(),
        ));
    }
    let installers = template_installers(i.salt_straw_only)?;
    factory_reset(&s, i, &installers)
}

// Both callers hold LIFECYCLE and have checked the device session and installers.
fn factory_reset(s: &Store, mut i: Instance, installers: &[PathBuf]) -> ApiResult<Instance> {
    let id = i.id.clone();
    i.idle_reset = IdleReset::Resetting;
    s.instances.lock().insert(id.clone(), i.clone());
    let result = save(s).and_then(|_| wipe_and_reinstall(s, i, installers));
    if result.is_err() {
        idle::failed(s, &id);
    }
    result
}

fn wipe_and_reinstall(s: &Store, mut i: Instance, installers: &[PathBuf]) -> ApiResult<Instance> {
    let serial = format!("emulator-{}", i.port);
    i.serial = Some(serial.clone());
    let old = if matches_avd(&i) {
        let old = device_id(&serial);
        let old = if valid_reset_id("", &old) {
            old
        } else {
            i.android_id.clone()
        };
        adb(&serial, &["emu", "kill"])?;
        old
    } else {
        i.android_id.clone()
    };
    // The console port can close before QEMU releases the userdata lock.
    // Wait for this AVD to exit before starting its replacement.
    let stopped = || {
        emulator_pids(&i.avd).is_empty()
            && [i.port, i.port + 1, i.port + 3000]
                .iter()
                .all(|port| std::net::TcpListener::bind(("127.0.0.1", *port)).is_ok())
    };
    for _ in 0..100 {
        if stopped() {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    if !stopped() {
        return Err(ApiError::Conflict(
            "Emulator is still shutting down. Try reset again.".into(),
        ));
    }
    i.running = false;
    i.serial = None;
    i.salt_straw_installed = false;
    i.salt_location_granted = None;
    i.notifications_granted = None;
    s.instances.lock().insert(i.id.clone(), i.clone());
    save(s)?;
    let mut child = emulator_command(&i, true).spawn()?;
    let serial = find_serial(&i.avd, i.port, &mut child)
        .ok_or_else(|| ApiError::internal("Reset emulator did not become ready"))?;
    i.serial = Some(serial.clone());
    i.running = true;
    i.android_id = device_id(&serial);
    s.instances.lock().insert(i.id.clone(), i.clone());
    save(s)?;
    // Read the OS-assigned ID after a real wipe. Never report an ID the
    // device did not actually adopt.
    if !valid_reset_id(&old, &i.android_id) {
        return Err(ApiError::internal(
            "Android did not confirm a fresh device ID. Retry reset.",
        ));
    }
    configure_keyboard(&serial);
    if !install_templates(&serial, installers) {
        return Err(ApiError::internal(
            "Clean template installation failed. Retry reset.",
        ));
    }
    i.salt_straw_installed = true;
    i.salt_location_granted = Some(grant_salt_location(&serial));
    i.notifications_granted = Some(notifications::grant(&serial));
    i.idle_reset = IdleReset::Off;
    instance_activity(&i.id);
    i.last_reset_ms = now_ms().max(i.last_reset_ms.saturating_add(1));
    s.instances.lock().insert(i.id.clone(), i.clone());
    save(s)?;
    Ok(i)
}
fn find_instance(s: &Store, id: &str) -> ApiResult<Instance> {
    s.instances
        .lock()
        .get(id)
        .cloned()
        .ok_or_else(|| ApiError::NotFound(format!("android instance {id}")))
}
fn choose_port(s: &Store) -> ApiResult<u16> {
    let instances = s.instances.lock();
    (5554..5650)
        .step_by(2)
        .find(|&port| {
            !instances.values().any(|i| i.port == port)
                && [port, port + 1, port + 3000]
                    .iter()
                    .all(|p| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok())
        })
        .ok_or_else(|| ApiError::Conflict("No Android emulator ports available".into()))
}
fn device_id(serial: &str) -> String {
    adb(
        serial,
        &["shell", "settings", "get", "secure", "android_id"],
    )
    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
    .unwrap_or_default()
}
fn valid_reset_id(old: &str, new: &str) -> bool {
    !new.is_empty() && new.len() <= 16 && new.bytes().all(|c| c.is_ascii_hexdigit()) && new != old
}

fn configure_keyboard(serial: &str) {
    let _ = adb(
        serial,
        &[
            "shell",
            "settings",
            "put",
            "secure",
            "show_ime_with_hardware_keyboard",
            "1",
        ],
    );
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
    tokio::task::spawn_blocking(move || {
        for i in &mut items {
            i.running = matches_avd(i);
            if i.running {
                i.android_id = device_id(i.serial.as_deref().unwrap());
            }
        }
        items.sort_by_key(|i| i.created_ms);
        Ok(Json(json!({"instances": items})))
    })
    .await
    .map_err(ApiError::internal)?
}
// Read the lifecycle state without waking Android or extending either timeout.
async fn session(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Instance>> {
    find_instance(&store(&ctx), &id).map(Json)
}
async fn create(State(ctx): State<Ctx>, Json(req): Json<CreateReq>) -> ApiResult<Json<Instance>> {
    tokio::task::spawn_blocking(move || create_blocking(ctx, req))
        .await
        .map_err(ApiError::internal)?
}

fn create_blocking(ctx: Ctx, req: CreateReq) -> ApiResult<Json<Instance>> {
    let _guard = LIFECYCLE.blocking_lock();
    if !cfg!(any(target_os = "macos", target_os = "linux")) {
        return Err(ApiError::unsupported("Android emulators"));
    }
    let installers = template_installers(req.salt_straw_only)?;
    let s = store(&ctx);
    let port = choose_port(&s)?;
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
        port,
        android_id,
        created_ms: now_ms(),
        last_reset_ms: 0,
        running: false,
        salt_straw_installed: false,
        salt_straw_only: req.salt_straw_only,
        idle_reset: IdleReset::Off,
        salt_location_granted: None,
        notifications_granted: None,
    };
    // Every user-facing simulator is a clean clone of the template device.
    // Keep the request field for API compatibility, but never create an unprovisioned device.
    {
        let mut child = match emulator_command(&i, true).spawn() {
            Ok(child) => child,
            Err(e) => {
                delete_avd(&i.avd, None);
                return Err(e.into());
            }
        };
        // Persist the registration before waiting for Android boot or APK
        // installation. Closing the PWA cannot orphan a newly requested AVD.
        s.instances.lock().insert(id.clone(), i.clone());
        save(&s)?;
        if let Some(serial) = find_serial(&i.avd, i.port, &mut child) {
            i.android_id = device_id(&serial);
            i.serial = Some(serial.clone());
            configure_keyboard(&serial);
            i.running = true;
            i.salt_straw_installed = install_templates(&serial, &installers);
            if !i.salt_straw_installed || !valid_reset_id("", &i.android_id) {
                delete_avd(&i.avd, Some(&serial));
                s.instances.lock().remove(&id);
                save(&s)?;
                return Err(ApiError::internal(
                    "Android template APKs were not found or could not be installed",
                ));
            }
            i.salt_location_granted = Some(grant_salt_location(&serial));
            i.notifications_granted = Some(notifications::grant(&serial));
        } else {
            delete_avd(&i.avd, None);
            s.instances.lock().remove(&id);
            save(&s)?;
            return Err(ApiError::internal("Android emulator did not become ready"));
        }
    }
    s.instances.lock().insert(id, i.clone());
    save(&s)?;
    Ok(Json(i))
}
fn find_serial(avd: &str, port: u16, child: &mut std::process::Child) -> Option<String> {
    let serial = format!("emulator-{port}");
    for _ in 0..120 {
        if child.try_wait().ok()?.is_some() {
            return None;
        }
        if adb(&serial, &["emu", "avd", "name"])
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).lines().next() == Some(avd))
            && adb(&serial, &["shell", "getprop", "sys.boot_completed"])
                .is_ok_and(|o| o.stdout.trim_ascii() == b"1")
        {
            return Some(serial);
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    let _ = child.kill();
    let _ = child.wait();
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
fn launch_app(serial: &str, package: &str, name: &str) -> ApiResult<()> {
    let output = adb(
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
            package,
        ],
    )?;
    let activity = String::from_utf8_lossy(&output.stdout);
    let component = activity
        .lines()
        .find(|l| l.starts_with(&format!("{package}/")))
        .ok_or_else(|| ApiError::bad(format!("{name} is missing. Check the APK installation.")))?;
    // am start -W may time out while Android is finishing a cold boot.
    // Verify the actual resumed activity, including for an already open app.
    let started = adb(
        serial,
        &[
            "shell",
            "am",
            "start",
            "-a",
            "android.intent.action.MAIN",
            "-c",
            "android.intent.category.LAUNCHER",
            "-n",
            component,
        ],
    )?;
    if started.status.success() {
        for _ in 0..40 {
            let active = adb(serial, &["shell", "dumpsys", "activity", "activities"])?;
            if String::from_utf8_lossy(&active.stdout).lines().any(|line| {
                (line.contains("topResumedActivity") || line.contains("mResumedActivity"))
                    && line.contains(&format!("{package}/"))
            }) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(400));
        }
    }
    Err(ApiError::bad(format!("{name} did not open. Try again.")))
}

fn launch_salt_straw(serial: &str) -> ApiResult<()> {
    launch_app(serial, SALT_STRAW_PACKAGE, "Salt & Straw")
}

fn launch_coffee_bean(serial: &str) -> ApiResult<()> {
    launch_app(serial, COFFEE_BEAN_PACKAGE, "Coffee Bean")
}

/// Keep a confirmed reset or deletion from racing account creation.
pub fn reserve_for_signup(
    ctx: &Ctx,
    id: &str,
) -> ApiResult<(Instance, tokio::sync::MutexGuard<'static, ()>)> {
    let guard = LIFECYCLE
        .try_lock()
        .map_err(|_| ApiError::Conflict("Android is busy. Try again shortly.".into()))?;
    Ok((find_instance(&store(ctx), id)?, guard))
}

/// A stopped phone still owns its account until reset or deletion.
pub fn has_device_session(ctx: &Ctx, id: &str, reset_ms: i64) -> bool {
    store(ctx)
        .instances
        .lock()
        .get(id)
        .is_some_and(|i| i.last_reset_ms == reset_ms)
}

pub async fn open_salt_straw(ctx: Ctx, id: String, expected_reset: i64) -> ApiResult<Instance> {
    open_app(ctx, id, expected_reset, SALT_STRAW_PACKAGE, launch_salt_straw).await
}

/// Open the Coffee Bean app on a registered emulator, with the same session
/// checks, location grant and idle-reset timer as the Salt & Straw launch.
pub async fn open_coffee_bean(ctx: Ctx, id: String, expected_reset: i64) -> ApiResult<Instance> {
    open_app(ctx, id, expected_reset, COFFEE_BEAN_PACKAGE, launch_coffee_bean).await
}

pub async fn open_insomnia(ctx: Ctx, id: String, expected_reset: i64) -> ApiResult<Instance> {
    open_app(ctx, id, expected_reset, INSOMNIA_PACKAGE, |serial| {
        launch_app(serial, INSOMNIA_PACKAGE, "Insomnia Cookies")
    }).await
}

async fn open_app(
    ctx: Ctx,
    id: String,
    expected_reset: i64,
    package: &'static str,
    launch: fn(&str) -> ApiResult<()>,
) -> ApiResult<Instance> {
    tokio::task::spawn_blocking(move || {
        let _guard = LIFECYCLE.blocking_lock();
        let target = find_instance(&store(&ctx), &id)?;
        if !target.salt_straw_installed
            || matches!(target.idle_reset, IdleReset::Resetting | IdleReset::Failed)
        {
            return Err(ApiError::Conflict(
                "Phone setup is incomplete. Check Android devices.".into(),
            ));
        }
        if target.last_reset_ms != expected_reset {
            return Err(ApiError::Conflict(
                "This emulator was reset. Refresh the device list.".into(),
            ));
        }
        let mut i = start_instance(&ctx, id)?;
        let serial = i
            .serial
            .as_deref()
            .ok_or_else(|| ApiError::bad("Emulator disconnected"))?;
        // Existing phones get the same defaults on their first merchant launch.
        if i.salt_location_granted != Some(true) {
            i.salt_location_granted = Some(grant_location(serial, package));
        }
        launch(serial)?;
        i.idle_reset = IdleReset::after_launch(now_ms());
        let s = store(&ctx);
        s.instances.lock().insert(i.id.clone(), i.clone());
        save(&s)?;
        instance_activity(&i.id);
        Ok(i)
    })
    .await
    .map_err(ApiError::internal)?
}
#[derive(Deserialize)]
struct StartOptions {
    #[serde(default)]
    background: bool,
}

async fn launch(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
    Query(options): Query<StartOptions>,
) -> ApiResult<Json<Instance>> {
    tokio::task::spawn_blocking(move || {
        let _guard = LIFECYCLE.blocking_lock();
        let i = start_instance(&ctx, id)?;
        // Warming a stopped phone must not extend an existing reset timer.
        if !options.background {
            idle::input(&i)?;
        }
        find_instance(&store(&ctx), &i.id)
    })
    .await
    .map_err(ApiError::internal)?
    .map(Json)
}

fn start_instance(ctx: &Ctx, id: String) -> ApiResult<Instance> {
    let s = store(ctx);
    let mut i = find_instance(&s, &id)?;
    instance_activity(&id);
    i.serial = Some(format!("emulator-{}", i.port));
    if matches_avd(&i) {
        i.android_id = device_id(i.serial.as_deref().unwrap());
        i.running = true;
        s.instances.lock().insert(id, i.clone());
        save(&s)?;
        return Ok(i);
    }
    let mut child = emulator_command(&i, false).spawn()?;
    let serial = find_serial(&i.avd, i.port, &mut child)
        .ok_or_else(|| ApiError::internal("Android emulator did not become ready"))?;
    i.android_id = device_id(&serial);
    i.serial = Some(serial.clone());
    configure_keyboard(&serial);
    i.running = true;
    s.instances.lock().insert(id, i.clone());
    save(&s)?;
    Ok(i)
}
async fn stop(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Instance>> {
    let _guard = LIFECYCLE
        .try_lock()
        .map_err(|_| ApiError::Conflict("Android is busy".into()))?;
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
    tokio::task::spawn_blocking(move || {
        let _guard = LIFECYCLE
            .try_lock()
            .map_err(|_| ApiError::Conflict("Android is busy".into()))?;
        let s = store(&ctx);
        let i = find_instance(&s, &id)?;
        delete_avd(&i.avd, i.serial.as_deref().filter(|_| matches_avd(&i)));
        s.instances.lock().remove(&id);
        save(&s)?;
        Ok(Json(json!({"ok":true})))
    })
    .await
    .map_err(ApiError::internal)?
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
struct ResetReq {
    confirmation: String,
    expected_reset_ms: i64,
}
async fn reset(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
    Json(req): Json<ResetReq>,
) -> ApiResult<Json<Value>> {
    let c = ctx.clone();
    let result = tokio::task::spawn_blocking(move || {
        reset_instance_blocking(&c, &id, &req.confirmation, req.expected_reset_ms)
    })
    .await
    .map_err(ApiError::internal)??;
    Ok(Json(
        json!({"ok": true, "ready": result.running, "instance": result}),
    ))
}

async fn input(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
    Json(req): Json<InputReq>,
) -> ApiResult<Json<Value>> {
    let s = store(&ctx);
    let i = find_instance(&s, &id)?;
    if req
        .expected_reset_ms
        .is_some_and(|expected| expected != i.last_reset_ms)
    {
        return Err(ApiError::Conflict(
            "Device session changed. Refresh Android.".into(),
        ));
    }
    if !matches_avd(&i) {
        return Err(ApiError::Conflict("Device disconnected".into()));
    }
    let serial = i
        .serial
        .as_deref()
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
    idle::input(&i)?;
    instance_activity(&id);
    let out = adb(serial, &args.iter().map(String::as_str).collect::<Vec<_>>())?;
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
        .route("/android/instances/{id}", delete(remove).get(session))
        .route("/android/instances/{id}/screenshot", route_get(screenshot))
        .route("/android/instances/{id}/stream", route_get(live::stream))
        .route("/android/instances/{id}/input", post(input))
        .route("/android/instances/{id}/reset", post(reset))
}
// Keep one shared clone and the dedicated Salt & Straw phone ready. Explicit
// stops still stick until the user opens the page or restarts the agent.
fn warm_phones(instances: &HashMap<String, Instance>) -> Vec<String> {
    [(false, "Android clone 1"), (true, "Salt & Straw")]
        .into_iter()
        .filter_map(|(dedicated, name)| {
            instances
                .values()
                .filter(|i| i.salt_straw_only == dedicated)
                .min_by_key(|i| (i.name != name, i.created_ms))
                .map(|i| i.id.clone())
        })
        .collect()
}

pub fn start(ctx: &Ctx) {
    let warm = warm_phones(&store(ctx).instances.lock());
    for id in warm {
        let host = ctx.clone();
        tokio::task::spawn_blocking(move || {
            let _guard = LIFECYCLE.blocking_lock();
            if let Err(e) = start_instance(&host, id) {
                tracing::warn!("Could not start Android emulator: {e}");
            }
        });
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            let s = store(&ctx);
            if let Err(e) = tokio::task::spawn_blocking(move || idle::sweep(&s)).await {
                tracing::warn!("Android idle worker interrupted: {e}");
            }
            let now_ms_value = now_ms();
            let activity = INSTANCE_ACTIVITY
                .get_or_init(Default::default)
                .lock()
                .clone();
            let idle_ids = {
                let s = store(&ctx);
                let instances = s.instances.lock();
                let warm = warm_phones(&instances);
                instances
                    .values()
                    .filter(|i| {
                        i.running
                            && !i.idle_reset.waiting()
                            && !warm.contains(&i.id)
                            && activity.get(&i.id).copied().unwrap_or(i.created_ms) + idle::IDLE_MS
                                < now_ms_value
                    })
                    .map(|i| i.id.clone())
                    .collect::<Vec<_>>()
            };
            for id in idle_ids {
                let Ok(_guard) = LIFECYCLE.try_lock() else {
                    continue;
                };
                if let Ok(mut i) = find_instance(&store(&ctx), &id) {
                    if i.idle_reset.waiting() || !i.running {
                        continue;
                    }
                    if matches_avd(&i) {
                        let _ = adb(i.serial.as_deref().unwrap(), &["emu", "kill"]);
                    }
                    i.running = false;
                    i.serial = None;
                    let s = store(&ctx);
                    s.instances.lock().insert(id, i);
                    let _ = save(&s);
                }
            }
        }
    });
}

#[cfg(test)]
mod disposable_test {
    use super::*;
    #[test]
    fn warm_only_the_shared_and_dedicated_phones() {
        let mut phones = HashMap::new();
        for (created, (id, name, dedicated)) in [
            ("extra", "Android clone 2", false),
            ("another", "Extra Salt", true),
            ("shared", "Android clone 1", false),
            ("salt", "Salt & Straw", true),
        ]
        .into_iter()
        .enumerate()
        {
            let phone = serde_json::from_value(json!({
                "id": id, "name": name, "created_ms": created, "avd": "test",
                "android_id": "abcd", "salt_straw_only": dedicated,
                "running": false, "salt_straw_installed": true
            }))
            .unwrap();
            phones.insert(id.to_owned(), phone);
        }
        assert_eq!(warm_phones(&phones), ["shared", "salt"]);
        phones.remove("shared");
        phones.remove("salt");
        assert_eq!(warm_phones(&phones), ["extra", "another"]);
        phones.remove("another");
        assert_eq!(warm_phones(&phones), ["extra"]);
    }

    #[test]
    fn rejects_missing_or_unchanged_device_ids() {
        for invalid in ["", "null", "deadbeef", "0123456789abcdef0"] {
            assert!(!valid_reset_id("deadbeef", invalid));
        }
        assert!(valid_reset_id("deadbeef", "0123456789abcdef"));
    }

    #[test]
    #[ignore = "creates a disposable Android emulator and requires the Salt & Straw APK"]
    fn reset_disposable_emulator() {
        reset_fixture(true);
    }

    #[test]
    #[ignore = "creates an isolated multi-app emulator and requires all template APKs"]
    fn idle_reset_shared_emulator() {
        reset_fixture(false);
    }

    fn reset_fixture(salt_straw_only: bool) {
        // The emulator registry is process-wide. Keep both ignored live tests
        // isolated from real devices even when invoked together.
        static FIXTURES: Mutex<()> = Mutex::new(());
        static ROOT: OnceLock<PathBuf> = OnceLock::new();
        let _fixture = FIXTURES.lock();
        let dir = ROOT
            .get_or_init(|| std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()))
            .clone();
        std::fs::create_dir_all(dir.join("android")).unwrap();
        let ctx = Ctx::new(ao_core::paths::Paths { data: dir.clone() });
        assert!(store(&ctx).file.starts_with(&dir));
        let Json(i) = create_blocking(
            ctx.clone(),
            CreateReq {
                name: Some("Disposable test".into()),
                salt_straw_only,
                install_salt_straw: true,
            },
        )
        .unwrap();
        struct Cleanup(Instance);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let i = &self.0;
                delete_avd(&i.avd, i.serial.as_deref().filter(|_| matches_avd(i)));
            }
        }
        let _cleanup = Cleanup(i.clone());
        assert!(matches_avd(&i));
        assert_eq!(i.idle_reset, IdleReset::Off);
        assert_eq!(i.salt_location_granted, Some(true));
        assert_eq!(i.notifications_granted, Some(true));
        let serial = i.serial.as_ref().unwrap();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let opened = rt
            .block_on(open_salt_straw(ctx.clone(), i.id.clone(), i.last_reset_ms))
            .unwrap();
        assert!(opened.idle_reset.waiting());
        notifications::tests::assert_granted(serial);
        assert!(adb(serial, &["shell", "touch", "/sdcard/ao-test-marker"])
            .unwrap()
            .status
            .success());
        assert!(reset_instance_blocking(&ctx, &i.id, "", i.last_reset_ms).is_err());
        let s = store(&ctx);
        let fresh = if salt_straw_only {
            reset_instance_blocking(&ctx, &i.id, "RESET_DEVICE_DATA", i.last_reset_ms).unwrap()
        } else {
            let expire = || {
                s.instances.lock().get_mut(&i.id).unwrap().idle_reset = IdleReset::Waiting {
                    at_ms: now_ms() - 1,
                };
            };
            expire();
            idle::input(&opened).unwrap();
            idle::sweep(&s);
            assert_eq!(
                find_instance(&s, &i.id).unwrap().last_reset_ms,
                i.last_reset_ms
            );
            expire();
            instance_activity(&i.id); // passive frame
            idle::sweep(&s);
            find_instance(&s, &i.id).unwrap()
        };
        assert!(matches_avd(&fresh));
        assert_eq!(fresh.idle_reset, IdleReset::Off);
        assert_eq!(fresh.salt_location_granted, Some(true));
        assert_eq!(fresh.notifications_granted, Some(true));
        assert!(idle::input(&opened).is_err());
        idle::sweep(&s);
        assert_eq!(
            find_instance(&s, &i.id).unwrap().last_reset_ms,
            fresh.last_reset_ms
        );
        assert!(fresh.last_reset_ms > i.last_reset_ms);
        assert!(fresh.salt_straw_installed);
        assert!(
            reset_instance_blocking(&ctx, &i.id, "RESET_DEVICE_DATA", i.last_reset_ms).is_err()
        );
        assert!(valid_reset_id(&i.android_id, &fresh.android_id));
        assert!(adb(
            serial,
            &["shell", "test", "!", "-e", "/sdcard/ao-test-marker"]
        )
        .unwrap()
        .status
        .success());
        launch_salt_straw(serial).unwrap();
        notifications::tests::assert_granted(serial);
        s.instances.lock().remove(&i.id);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
