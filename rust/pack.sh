#!/bin/sh
# Builds the desktop app into target/tickr, one program that needs nothing else. With a version and the signing key's file it
# makes a release for Linux and Windows too, in target/release-files, which copies already installed update themselves to:
# ./pack.sh 0.2.0 key.pem
set -eu
cd "$(dirname "$0")"
mise exec -- cargo build --release -p tickr-app
if [ $# -eq 2 ]; then
  ./linux.sh
  ./windows.sh build
  out=target/release-files parts=$(mktemp -d); trap 'rm -rf "$parts"' EXIT
  rm -rf "$out"; mkdir -p "$out"
  url=https://github.com/${TICKR_RELEASES:-firatsivrikaya/tickr-releases}/releases
  make() { target/release/tickr release "$1" "$url" "$2" "$parts/$3" "$3" "$4"; cp ../LICENSE "$parts/$3/tickr/"; cp "$parts/$3"/*.json "$parts/$3"/*.gz "$out/"; }
  make "$1" "$2" linux-x64 target/x86_64-unknown-linux-gnu/release/tickr
  make "$1" "$2" windows-x64 target/x86_64-pc-windows-gnullvm/release/tickr.exe
  cp INSTALL.md "$out/"
  tar -C "$parts/linux-x64" -cJf "$out/tickr-app-linux.tar.xz" tickr
  (cd "$parts/windows-x64" && zip -qr - tickr) >"$out/tickr-app-windows.zip"
  ls -l "$out"
else
  # Moved into place, as one that is running cannot be written over.
  cp target/release/tickr target/tickr.new && mv target/tickr.new target/tickr
  ls -l target/tickr
fi
