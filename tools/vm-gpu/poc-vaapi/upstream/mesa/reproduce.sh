#!/bin/bash
# reproduce.sh: in a guest with virgl and GStreamer's va plugin. Converts one white RGBA picture to NV12 by VA-API and
# reads it back. Right is Y 235, U 128, V 128, or Y 255 in full range.
set -eu
out=$(mktemp)
trap 'rm -f "$out"' EXIT
gst-launch-1.0 -q videotestsrc num-buffers=1 pattern=white ! video/x-raw,format=RGBA,width=640,height=480 ! \
    vapostproc ! video/x-raw,format=NV12 ! filesink location="$out"
python3 - "$out" <<'P'
import sys

data = open(sys.argv[1], 'rb').read()
y, u, v = data[240 * 640 + 320], data[480 * 640 + 120 * 640 + 320], data[480 * 640 + 120 * 640 + 321]
good = y in range(233, 256) and abs(u - 128) < 3 and abs(v - 128) < 3
print(f'{"PASS" if good else "FAIL"}: Y {y} U {u} V {v}')
sys.exit(not good)
P
