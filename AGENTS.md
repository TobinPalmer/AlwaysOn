# AlwaysOn build versions

Every production release build must rebuild the web app and generate a fresh, visible build version. Keep the base release
version in `Cargo.toml` and `web/package.json` aligned. `web/vite.config.ts` adds unique build
metadata and emits `build-version.txt`; the embedded agent reports that same version through its
health and info endpoints. Preserve this behavior when changing the build or release process.

# Release workflow

Whenever a big change is complete, commit and push the changes, then publish all versions, including
the phone version and the PC version. Production releases must use the aligned version numbers and
fresh build metadata described above.
