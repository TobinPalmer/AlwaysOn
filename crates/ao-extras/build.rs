// The emulator is optional. Keep SDK-free builds usable with manual controls.
use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=android");
    for key in [
        "ANDROID_SDK_ROOT",
        "JAVA_HOME",
        "ALWAYSON_ANDROID_BUILD_TOOLS",
    ] {
        println!("cargo:rerun-if-env-changed={key}");
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    for name in ["salt-ui.apk", "coffee-verify.apk"] {
        fs::write(out.join(name), []).unwrap();
    }
    if !matches!(
        env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("macos" | "linux")
    ) {
        return;
    }
    let sdk = PathBuf::from(
        env::var_os("ANDROID_SDK_ROOT")
            .unwrap_or_else(|| "/opt/homebrew/share/android-commandlinetools".into()),
    );
    let platform = sdk.join("platforms/android-35/android.jar");
    let tools = sdk
        .join("build-tools")
        .join(env::var_os("ALWAYSON_ANDROID_BUILD_TOOLS").unwrap_or_else(|| "35.0.0".into()));
    if !platform.is_file() || !tools.join("d8").is_file() {
        println!("cargo:warning=Android SDK 35 unavailable. Using manual Android controls.");
        return;
    }
    let status = Command::new("sh")
        .arg("android/build.sh")
        .args([&platform, &tools, &out])
        .status()
        .expect("start Android SDK build");
    assert!(
        status.success(),
        "Could not build the Android sign-in helpers"
    );
}
