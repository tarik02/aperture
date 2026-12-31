#!/bin/bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
mkdir bridge
cd bridge
xcrun clang -O3 -Wall -fobjc-arc -c "$src/metal.m" -o metal.o
xcrun clang -O3 -Wall -DGL_GLEXT_PROTOTYPES -dynamiclib \
    -I../opt/libepoxy-angle/include -I../opt/libangle/include \
    "$src"/{angle,capture,sink}.c -L../opt/libangle/lib -lEGL -lGLESv2 \
    metal.o -framework Foundation -framework Metal -framework CoreVideo -framework CoreMedia -framework CoreFoundation -framework VideoToolbox \
    -Wl,-reexport_library,../opt/libepoxy-angle/lib/libepoxy.0.dylib \
    -Wl,-headerpad_max_install_names -o bridge.dylib
cp ../opt/virglrenderer/lib/libvirglrenderer.1.dylib renderer.dylib
cp ../opt/qemu-virgl/bin/qemu-system-aarch64 .
