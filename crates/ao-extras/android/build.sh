#!/bin/sh
# A test-only app targeting itself. No release credentials or third-party APK modifications.
set -eu
platform=$1
tools=$2
out=$3
if [ -z "${JAVA_HOME:-}" ] && [ -d /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ]; then
  export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
fi
if [ -n "${JAVA_HOME:-}" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
work=$(mktemp -d "$out/ui.XXXXXX")
trap 'rm -rf "$work"' EXIT
javac --release 8 -Xlint:-options -classpath "$platform" -d "$work" android/SignInScreen.java
"$tools/d8" --min-api 29 --lib "$platform" --output "$work" "$work"/app/alwayson/saltui/*.class
"$tools/aapt2" link -I "$platform" --manifest android/AndroidManifest.xml -o "$work/base.apk"
jar uf "$work/base.apk" -C "$work" classes.dex
# Throwaway local debug signing key. The helper is installed only during an action.
keytool -genkeypair -keystore "$work/debug.jks" -storepass android -keypass android -keyalg RSA \
  -alias test -dname 'CN=AlwaysOn local UI test' -validity 3650
"$tools/apksigner" sign --ks "$work/debug.jks" --ks-pass pass:android --v4-signing-enabled false \
  --out "$out/salt-ui.apk" "$work/base.apk"
