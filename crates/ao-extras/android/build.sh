#!/bin/sh
# Separate test-only apps keep network access away from the credential helper.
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
build_helper() {
  source_dir=$1
  entry=$2
  name=$3
  mkdir "$work/$name"
  javac --release 8 -Xlint:-options -classpath "$platform" -d "$work/$name" "$source_dir/$entry.java"
  "$tools/d8" --min-api 29 --lib "$platform" --output "$work" "$work/$name"/app/alwayson/*/*.class
  "$tools/aapt2" link -I "$platform" --manifest "$source_dir/AndroidManifest.xml" -o "$work/base.apk"
  jar uf "$work/base.apk" -C "$work" classes.dex
  "$tools/apksigner" sign --ks "$work/debug.jks" --ks-pass pass:android --v4-signing-enabled false \
    --out "$out/$name.apk" "$work/base.apk"
}
# Throwaway local debug signing key. The helper is installed only during an action.
keytool -genkeypair -keystore "$work/debug.jks" -storepass android -keypass android -keyalg RSA \
  -alias test -dname 'CN=AlwaysOn local UI test' -validity 3650
build_helper android SignInScreen salt-ui
build_helper android/verify Verify coffee-verify
