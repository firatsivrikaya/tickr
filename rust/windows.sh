#!/bin/sh
# Builds tickr.exe on Linux with llvm-mingw, which is in $MINGW: ./windows.sh [cargo's arguments]
set -eu
cd "$(dirname "$0")"
MINGW=${MINGW:-$HOME/.cache/tickr-verify/win/llvm-mingw}
triple=x86_64-pc-windows-gnullvm
export PATH=$MINGW/bin:$PATH AWS_LC_SYS_PREBUILT_NASM=1
export CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER=x86_64-w64-mingw32-clang
export CC_x86_64_pc_windows_gnullvm=x86_64-w64-mingw32-clang CXX_x86_64_pc_windows_gnullvm=x86_64-w64-mingw32-clang++
export AR_x86_64_pc_windows_gnullvm=llvm-ar
# What Explorer shows of the program.
mkdir -p target/windows
magick app/assets/icon.png -define icon:auto-resize=256,64,48,32,16 target/windows/tickr.ico
version=$(sed -nE '/^\[workspace.package\]/,/^$/s/^version = "(.*)"/\1/p' Cargo.toml)
cat >target/windows/tickr.rc <<RC
1 ICON "tickr.ico"
1 VERSIONINFO
BEGIN
  BLOCK "StringFileInfo" BEGIN BLOCK "040904b0" BEGIN
    VALUE "FileDescription", "tickr"
    VALUE "ProductName", "tickr"
    VALUE "FileVersion", "$version"
  END END
  BLOCK "VarFileInfo" BEGIN VALUE "Translation", 0x409, 1200 END
END
RC
(cd target/windows && x86_64-w64-mingw32-windres tickr.rc tickr.o)
# The unwinder goes into the program, which then needs nothing beside it.
export CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_RUSTFLAGS="-C target-feature=+crt-static -C link-arg=$PWD/target/windows/tickr.o"
exec mise exec -- cargo "${@:-build}" --release --target $triple -p tickr-app
