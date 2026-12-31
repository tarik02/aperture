#!/bin/bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
base=$(cd "$1/opt" && pwd)
mkdir -m 700 "$2"
cd "$2"
epoxy=$base/libepoxy-angle/lib/libepoxy.0.dylib
angle=$base/libangle/lib
virgl=$base/virglrenderer/lib/libvirglrenderer.1.dylib
exe=qemu-system-aarch64
xcrun clang -O3 -Wall -fobjc-arc -c "$src/metal.m" -o metal.o
xcrun clang -O3 -Wall -DGL_GLEXT_PROTOTYPES -dynamiclib \
    -I"$base/libepoxy-angle/include" -I"$base/libangle/include" \
    "-DANGLE_LIB=\"$angle/libGLESv2.dylib\"" "-DEPOXY_LIB=\"$epoxy\"" \
    "$src"/{angle,capture,sink}.c -L"$angle" -lEGL -lGLESv2 \
    metal.o -framework Foundation -framework Metal -framework CoreVideo -framework CoreMedia -framework CoreFoundation -framework VideoToolbox \
    -Wl,-reexport_library,"$epoxy" -Wl,-headerpad_max_install_names -Wl,-install_name,"$PWD/bridge.dylib" -o bridge.dylib
install_name_tool -change '@@HOMEBREW_PREFIX@@/opt/libepoxy-angle/lib/libepoxy.0.dylib' "$epoxy" \
    -change '@@HOMEBREW_PREFIX@@/opt/libangle/lib/libEGL.dylib' "$angle/libEGL.dylib" \
    -change '@@HOMEBREW_PREFIX@@/opt/libangle/lib/libGLESv2.dylib' "$angle/libGLESv2.dylib" bridge.dylib
cp "$virgl" renderer.dylib
chmod +w renderer.dylib
install_name_tool -change "$epoxy" "$PWD/bridge.dylib" renderer.dylib
cp "$base/qemu-virgl/bin/$exe" "$exe"
chmod +w "$exe"
install_name_tool -change "$virgl" "$PWD/renderer.dylib" "$exe"
codesign -fs - bridge.dylib renderer.dylib
codesign -fs - --preserve-metadata=entitlements "$exe"
./"$exe" --version
