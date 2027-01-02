#!/bin/bash
# build.sh NEXT OUT: libvirglrenderer-1.dll and host-encoder.exe with both paths, the bridge and VA-API through NVENC.
# NEXT is a checkout of feat/gpu-vm-next at 64510e74, with the tools that its winq4/README.md names on PATH.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
next=$(cd "$1" && pwd)
mkdir "$2" && cd "$2"
PYTHONPATH=$next/tools/vm-gpu python3 -B - <<'P'
import os
from pathlib import Path

import windows_host as w

here = Path.cwd()
w.download('bridge', here)
w.build_helper(here, {'PATH': os.environ['PATH']})
w.prepare_renderer(here)
P
patch -d src -p1 <"$here/renderer.patch"
cp encode/nvEncodeAPI.h src/src/vrend/
export PKG_CONFIG_LIBDIR=$PWD/ucrt64/lib/pkgconfig PKG_CONFIG_PATH=
meson setup --cross-file "$next/tools/vm-gpu/winq4/cross" --buildtype=release \
    -Dtests=false -Dvideo=true -Dvenus=false build src
ninja -C build -j "${JOBS:-2}" src/libvirglrenderer-1.dll
