# AlwaysOn build versions

Every production release build must rebuild the web app and generate a fresh, visible build version. Keep the base release
version in `Cargo.toml` and `web/package.json` aligned. `web/vite.config.ts` adds unique build
metadata and emits `build-version.txt`; the embedded agent reports that same version through its
health and info endpoints. Preserve this behavior when changing the build or release process.

# Release workflow

For small changes, go straight to the requested edit. Keep any necessary review or checks brief and focused on the change, then deploy promptly to all targets. Skip the full review and test suite unless the change warrants them or the user requests them.

Whenever a big change is complete, commit and push the changes, then publish all versions, including
the phone version and the PC version. Production releases must use the aligned version numbers and
fresh build metadata described above.

Every deployment must update all distribution targets. Rebuild and restart the local PC agent, rebuild the phone PWA, and verify that the Vercel production deployment is ready and serves the same build version. Keep the repository-level Vercel configuration in place so pushes build from `web/` with the correct install and output paths.
