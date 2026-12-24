#!/bin/sh
# Builds the desktop app into target/tickr, one program that needs nothing else. With a version and the signing key's file it
# makes a release too, in target/release-files, which copies already installed update themselves to:
# ./pack.sh 0.2.0 key.pem
set -eu
cd "$(dirname "$0")"
mise exec -- cargo build --release -p tickr-app
if [ $# -eq 2 ]; then
  rm -rf target/release-files
  target/release/tickr release "$1" "https://github.com/${TICKR_RELEASES:-firatsivrikaya/tickr-releases}/releases" "$2" target/release-files
  cp ../LICENSE target/release-files/tickr/
  tar -C target/release-files -cJf "target/release-files/tickr-$1-rust-linux-x64.tar.xz" tickr
  ls -l target/release-files
else
  # Moved into place, as one that is running cannot be written over.
  cp target/release/tickr target/tickr.new && mv target/tickr.new target/tickr
  ls -l target/tickr
fi
