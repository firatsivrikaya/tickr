#!/bin/sh
# Plays a whole self-update with releases of its own: an installed 0.2.0 fetches 0.3.0, refuses a forged one, starts the new
# one, and the new one has the old server make way.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
openssl genpkey -algorithm ed25519 -out "$work/key.pem"; openssl genpkey -algorithm ed25519 -out "$work/other.pem"
tickr=$PWD/target/release/tickr url=http://127.0.0.1:9100/releases
"$tickr" release 0.2.0 $url "$work/key.pem" "$work/old"
"$tickr" release 0.3.0 $url "$work/key.pem" "$work/new"
"$tickr" release 0.4.0 $url "$work/other.pem" "$work/forged"
export work runtime=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
printf 'output HEADLESS-1 resolution 1360x820\n' >"$work/sway.conf"
exec timeout 60 unshare -rn sh -c '
  ip link set lo up
  export HOME=$work/home TICKR_HOME=$work/home/tickr PORT=8912; mkdir -p "$HOME"
  serve() { rm -rf "$work/web"; mkdir -p "$work/web/releases/latest/download" "$work/web/releases/download/v$2"; cp "$work/$1"/*.json "$work/web/releases/latest/download/"; cp "$work/$1"/*.gz "$work/web/releases/download/v$2/"; }
  serve new 0.3.0; node -e "const f=require(\"fs\");require(\"http\").createServer((q,r)=>{try{r.end(f.readFileSync(process.env.work+\"/web\"+q.url))}catch{r.statusCode=404;r.end()}}).listen(9100,\"127.0.0.1\")" & sleep 0.5
  "$work/old/tickr/tickr" update; "$work/old/tickr/tickr" update
  serve forged 0.4.0; "$work/old/tickr/tickr" update || true
  ls "$TICKR_HOME/desktop/versions"
  about() { curl -s http://127.0.0.1:$PORT/api/about; echo; }
  "$work/old/tickr/tickr" serve & sleep 0.5; about
  export XDG_RUNTIME_DIR=$runtime; before=$(ls "$runtime")
  WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c "$work/sway.conf" >/dev/null 2>&1 & sleep 1
  for f in $(ls "$runtime" | grep -E "^wayland-[0-9]+$"); do case "$before" in *$f*) ;; *) export WAYLAND_DISPLAY=$f ;; esac; done
  "$work/old/tickr/tickr" & app=$!; sleep 1; echo "running: $(readlink /proc/$app/exe | sed "s|$work||")"; about; ls "$TICKR_HOME/desktop/versions/0.3.0"
  pkill -P $$ || true; pkill -f "$work" || true'
