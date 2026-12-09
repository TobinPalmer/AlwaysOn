fn main() {
    // rust-embed needs the folder to exist at compile time. The real PWA is built by
    // `npm run build` in /web (scripts/build.sh does both).
    let dist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/dist");
    if !dist.exists() {
        std::fs::create_dir_all(&dist).ok();
        std::fs::write(dist.join("index.html"), "<!doctype html><title>AlwaysOn</title><p>PWA not built. Run scripts/build.sh</p>").ok();
    }
    println!("cargo:rerun-if-changed=../../web/dist");
}
