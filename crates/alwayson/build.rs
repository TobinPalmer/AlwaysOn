fn main() {
    // rust-embed needs the folder to exist at compile time. The real PWA is built by
    // `npm run build` in /web (scripts/build.sh does both).
    let dist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/dist");
    if !dist.exists() {
        std::fs::create_dir_all(&dist).ok();
        std::fs::write(
            dist.join("index.html"),
            "<!doctype html><title>AlwaysOn</title><p>PWA not built. Run scripts/build.sh</p>",
        )
        .ok();
    }
    println!("cargo:rerun-if-changed=../../web/dist");

    // macOS: embed an Info.plist (bundle id + privacy usage strings) so camera / mic / Apple Events
    // permission prompts work when the bare binary runs as a LaunchAgent.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let dir = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let sdk = std::process::Command::new("/usr/bin/xcrun")
            .args(["--sdk", "macosx", "--show-sdk-path"])
            .output()
            .unwrap();
        let sdk = String::from_utf8(sdk.stdout).unwrap();
        let sdk = sdk.trim();
        for (name, output, flags) in [
            (
                "Notifications",
                "Notifications",
                &["-framework", "Cocoa", "-framework", "UserNotifications"][..],
            ),
            ("Permissions", "Permissions.o", &["-c"][..]),
        ] {
            let source = format!("platform/macos/{name}.m");
            println!("cargo:rerun-if-changed={source}");
            assert!(std::process::Command::new("/usr/bin/clang")
                .args([
                    "-isysroot",
                    sdk,
                    "-isystem",
                    &format!("{sdk}/usr/include"),
                    "-fobjc-arc",
                    "-fblocks",
                    "-Os"
                ])
                .arg(source)
                .args(flags)
                .arg("-o")
                .arg(dir.join(output))
                .status()
                .unwrap()
                .success());
        }
        println!(
            "cargo:rustc-link-arg={}",
            dir.join("Permissions.o").display()
        );
        for framework in [
            "Cocoa",
            "ApplicationServices",
            "AVFoundation",
            "CoreBluetooth",
            "CoreLocation",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        let src =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("platform/macos/Info.plist");
        println!("cargo:rerun-if-changed={}", src.display());
        let text = std::fs::read_to_string(&src)
            .expect("platform/macos/Info.plist")
            .replace("@VERSION@", env!("CARGO_PKG_VERSION"));
        let out = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("Info.plist");
        std::fs::write(&out, text).expect("write Info.plist");
        println!(
            "cargo:rustc-link-arg-bins=-Wl,-sectcreate,__TEXT,__info_plist,{}",
            out.display()
        );
    }
}
