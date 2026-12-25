#!/bin/sh
# Builds tickr for Linux systems from 2020 on (glibc 2.31), whatever this one has. Needs cargo-zigbuild, in $ZIGBUILD or on the
# path, and zig, which mise fetches.
set -eu
cd "$(dirname "$0")"
export PATH=${ZIGBUILD:-$HOME/.cache/tickr-verify/linux/bin}:$PATH
exec mise exec zig@0.15 -- cargo zigbuild --release --target x86_64-unknown-linux-gnu.2.31 -p tickr-app
