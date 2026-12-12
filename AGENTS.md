# AlwaysOn build versions

Every production release build must rebuild the web app and generate a fresh, visible build version. Keep the base release
version in `Cargo.toml` and `web/package.json` aligned. `web/vite.config.ts` adds unique build
metadata and emits `build-version.txt`; the embedded agent reports that same version through its
health and info endpoints. Preserve this behavior when changing the build or release process.
