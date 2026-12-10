fn main() {
    // rust-embed needs the folder to exist at compile time. The real PWA is built by
    // `npm run build` in /web (scripts/build.sh does both).
    let dist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/dist");
    if !dist.exists() {
        std::fs::create_dir_all(&dist).ok();
        std::fs::write(dist.join("index.html"), "<!doctype html><title>AlwaysOn</title><p>PWA not built. Run scripts/build.sh</p>").ok();
    }
    println!("cargo:rerun-if-changed=../../web/dist");

    // macOS: embed an Info.plist (bundle id + privacy usage strings) so camera / mic / Apple Events
    // permission prompts work when the bare binary runs as a LaunchAgent.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("platform/macos/Info.plist");
        println!("cargo:rerun-if-changed={}", src.display());
        let text = std::fs::read_to_string(&src).expect("platform/macos/Info.plist").replace("@VERSION@", env!("CARGO_PKG_VERSION"));
        let out = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("Info.plist");
        std::fs::write(&out, text).expect("write Info.plist");
        println!("cargo:rustc-link-arg-bins=-Wl,-sectcreate,__TEXT,__info_plist,{}", out.display());
    }
}
