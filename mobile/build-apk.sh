#!/usr/bin/env bash
# Builds mobile/cargo.apk from mobile/app.
# Usage: bash mobile/build-apk.sh [default-server-url]
set -euo pipefail

cd "$(dirname "$0")/.."

SDK="mobile/.android-sdk"
BT="$SDK/build-tools/35.0.0"
ANDROID_JAR="$SDK/platforms/android-35/android.jar"
APP="mobile/app"
OUT="mobile/build"
KEYSTORE="mobile/cargo.keystore"
KS_PASS="cargo123"

if [ ! -f "$BT/aapt2.exe" ]; then
  echo "Android SDK not found at $SDK. See mobile/README.md for setup."
  exit 1
fi

node mobile/.tools/make-icon.js

rm -rf "$OUT"
mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/src/com/cargo/app"
cp "$APP/java/com/cargo/app/MainActivity.java" "$OUT/src/com/cargo/app/MainActivity.java"

if [ -n "${1:-}" ]; then
  node -e "const fs=require('fs');const p=process.argv[1];const u=process.argv[2].replace(/\/+\$/,'');let s=fs.readFileSync(p,'utf8');s=s.replace(/DEFAULT_URL = \"[^\"]*\"/, 'DEFAULT_URL = \"'+u+'\"');fs.writeFileSync(p,s)" "$OUT/src/com/cargo/app/MainActivity.java" "$1"
fi

echo "1/6 resources"
"$BT/aapt2.exe" compile --dir "$APP/res" -o "$OUT/res.zip"
"$BT/aapt2.exe" link -o "$OUT/app-unsigned.apk" -I "$ANDROID_JAR" \
  --manifest "$APP/AndroidManifest.xml" -R "$OUT/res.zip" --java "$OUT/gen" \
  --min-sdk-version 24 --target-sdk-version 34 --version-code 1 --version-name 1.0

echo "2/6 java"
javac --release 11 -cp "$ANDROID_JAR" -d "$OUT/classes" "$OUT/src/com/cargo/app/MainActivity.java"

echo "3/6 dex"
jar cf "$OUT/classes.jar" -C "$OUT/classes" .
java -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --lib "$ANDROID_JAR" --min-api 24 --output "$OUT/dex" "$OUT/classes.jar"

echo "4/6 package"
python mobile/.tools/add-dex.py "$OUT/app-unsigned.apk" "$OUT/dex/classes.dex"
"$BT/zipalign.exe" -f -p 4 "$OUT/app-unsigned.apk" "$OUT/app-aligned.apk"

echo "5/6 sign"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -alias cargo -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass "$KS_PASS" -keypass "$KS_PASS" -dname "CN=Cargo, O=Cargo, C=IN"
fi
java -jar "$BT/lib/apksigner.jar" sign --ks "$KEYSTORE" --ks-pass "pass:$KS_PASS" \
  --key-pass "pass:$KS_PASS" --out mobile/cargo.apk "$OUT/app-aligned.apk"

echo "6/6 verify"
java -jar "$BT/lib/apksigner.jar" verify --verbose --print-certs mobile/cargo.apk | head -14
echo "APK: mobile/cargo.apk"
