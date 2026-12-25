#!/bin/sh
# Rewrites zones.bin, every time zone in one file for Windows, which has none of its own: for each its name, how long its table is
# and the table. Needs `zic` and the zones' source, which Linux has.
set -eu
cd "$(dirname "$0")"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
zic -b slim -d "$out" /usr/share/zoneinfo/tzdata.zi
python3 - "$out" <<'P'
import os, sys
root = sys.argv[1]
names = sorted(os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs)
with open('zones.bin', 'wb') as to:
    for name in names:
        table = open(os.path.join(root, name), 'rb').read()
        to.write(bytes([len(name)]) + name.encode() + len(table).to_bytes(2, 'big') + table)
print(len(names), 'zones')
P
