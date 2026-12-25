#!/bin/sh
# Builds tickr.app on a Mac, for both kinds of processor in one: ./mac.sh, or with a version, where releases are and the signing
# key's file for a release in target/release-files.
set -eu
cd "$(dirname "$0")"
export MACOSX_DEPLOYMENT_TARGET=11.0
version=${1:-$(sed -nE '/^\[workspace.package\]/,/^$/s/^version = "(.*)"/\1/p' Cargo.toml)}
for arch in aarch64 x86_64; do cargo build --release -p tickr-app --target $arch-apple-darwin; done
app=target/mac/tickr.app
rm -rf target/mac; mkdir -p $app/Contents/MacOS $app/Contents/Resources target/mac/tickr.iconset
lipo -create -output $app/Contents/MacOS/tickr target/aarch64-apple-darwin/release/tickr target/x86_64-apple-darwin/release/tickr
for size in 16 32 128 256 512; do
  sips -z $size $size app/assets/icon.png --out target/mac/tickr.iconset/icon_${size}x$size.png >/dev/null
  sips -z $((size * 2)) $((size * 2)) app/assets/icon.png --out target/mac/tickr.iconset/icon_${size}x$size@2x.png >/dev/null
done
iconutil -c icns target/mac/tickr.iconset -o $app/Contents/Resources/tickr.icns
cat >$app/Contents/Info.plist <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>io.github.firatsivrikaya.tickr</string>
  <key>CFBundleName</key><string>tickr</string>
  <key>CFBundleExecutable</key><string>tickr</string>
  <key>CFBundleIconFile</key><string>tickr</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
P
if [ $# -eq 3 ]; then
  out=target/release-files; mkdir -p $out
  for pair in mac-arm64:aarch64 mac-x64:x86_64; do
    $app/Contents/MacOS/tickr release "$1" "$2" "$3" target/mac/${pair%:*} ${pair%:*} target/${pair#*:}-apple-darwin/release/tickr
    cp target/mac/${pair%:*}/*.json target/mac/${pair%:*}/*.gz $out/
  done
  cp target/mac/mac-arm64/tickr/release.json $app/Contents/Resources/
fi
# Without a paid certificate, which a Mac asks its owner about once. It runs nothing on its own processors that has no signature.
codesign --force --deep --sign - $app
codesign --verify --strict $app
[ $# -ne 3 ] || ditto -c -k --keepParent $app target/release-files/tickr-app-mac.zip
