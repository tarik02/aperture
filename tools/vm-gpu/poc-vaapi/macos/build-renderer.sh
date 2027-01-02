#!/bin/bash
# build-renderer.sh KIT BOTTLES TOOLS: puts a virglrenderer with the VideoToolbox backend into KIT, a private copy.
# BOTTLES: the unpacked bottles with headers (opt/ of a build of ../../macos-qemu).
# TOOLS: what reclaim.py unpacked: python/, bin/ninja, bin/pkgconf and src/python/wheels.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
kit=$(cd "$1" && pwd) bottles=$(cd "$2" && pwd) tools=$(cd "$3" && pwd)
revision=e7377ce61780cbf710b0bc9218cc6347aafedc05 # of the pinned bottle, see its INSTALL_RECEIPT.json
work=$(mktemp -d /tmp/ap-vaapi-build.XXXX)
trap 'rm -rf "$work"' EXIT
cd "$work"
mkdir src pc stubs home tmp
export HOME=$work/home TMPDIR=$work/tmp
curl -fsSL "https://gitlab.freedesktop.org/miles.buckton/virglrenderer/-/archive/$revision/v.tar.gz" | tar xz -C src --strip-components=1
patch -d src -p1 <"$here/virglrenderer-vt.patch"
cp -R "$tools/python" python
py=$work/python/bin/python3
"$py" -m pip -q --isolated install --no-deps "$tools"/src/python/wheels/meson-*.whl
"$py" -m pip -q --isolated install mako pyyaml
cp "$tools/bin/pkgconf" pkg-config
cp "$tools/bin/ninja" ninja
cat >pc/epoxy.pc <<P
epoxy_has_egl=1
epoxy_has_glx=0
epoxy_has_wgl=0
Name: epoxy
Description: GL dispatch
Version: 1.5.11
Libs: -L$work/stubs -lepoxy
Cflags: -I$bottles/libepoxy-angle/include -I$bottles/libangle/include
P
cp "$kit/opt/libepoxy-angle/lib/libepoxy.0.dylib" stubs/libepoxy.dylib
chmod u+w stubs/libepoxy.dylib
install_name_tool -id @loader_path/bridge.dylib stubs/libepoxy.dylib
codesign -fs - stubs/libepoxy.dylib
export PATH=$work/python/bin:$work:/usr/bin:/bin:/usr/sbin:/sbin PKG_CONFIG_LIBDIR=$work/pc PKG_CONFIG_PATH=$work/pc
cd src
# Without Venus: a kit that is started with venus=on needs that taken out of QEMU's arguments.
"$py" -m mesonbuild.mesonmain setup build --buildtype=release -Dplatforms=egl -Dvenus=false -Dneptune=false \
    -Dvideo=true -Dtests=false --wrap-mode=nodownload
ninja -C build -j4 src/libvirglrenderer.1.dylib
cp build/src/libvirglrenderer.1.dylib "$kit/bridge/renderer.dylib"
install_name_tool -id @loader_path/renderer.dylib "$kit/bridge/renderer.dylib"
codesign -fs - "$kit/bridge/renderer.dylib"
