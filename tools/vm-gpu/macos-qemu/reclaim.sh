#!/bin/bash
set -euo pipefail

src=$(cd "$(dirname "$0")" && pwd)
opt=$PWD/opt
bin=$PWD/bridge/qemu-system-aarch64
cd reclaim
r=$PWD
export HOME=$r/home TMPDIR=$r/tmp CFFIXED_USER_HOME=$r/home XDG_CACHE_HOME=$r/cache CLANG_MODULE_CACHE_PATH=$r/modules
export PIP_NO_INDEX=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_CACHE_DIR=$r/cache/pip PYTHONNOUSERSITE=1
export PATH=$r/bin:$r/python/bin:/usr/bin:/bin:/usr/sbin:/sbin
export PKG_CONFIG_LIBDIR=$r/pc PKG_CONFIG_PATH=$r/pc
mkdir -p home tmp cache modules bin pc stubs

tar xf python.tar.gz
python3 -m pip install --no-deps ./*-*.whl
unzip -p ninja.whl '*/scripts/ninja' > bin/ninja
chmod +x bin/ninja
tar xf pkgconf.tar.xz
(cd pkgconf-2.5.1; ./configure --prefix="$r" --disable-shared; make -j2; make install) > pkgconf.log 2>&1
ln -s pkgconf bin/pkg-config
mkdir src
tar xf qemu.tar.gz -C src --strip-components=1
grep -q f5772a62ec52591ff6870b7e8ef32482371f22c6 src/subprojects/keycodemapdb.wrap
mkdir src/subprojects/keycodemapdb
tar xf keymap.tar.gz -C src/subprojects/keycodemapdb --strip-components=1
(cd src; patch -F0 -p1 < "$src/qemu-hvf.patch")

# Compile against bottle headers and link against the kit's final install names.
for pc in "$opt"/*/lib/pkgconfig/*.pc; do
    sed -E -e "s|@@HOMEBREW_CELLAR@@/([^/]+)/[^/[:space:]]+|$opt/\1|g" \
        -e "s|@@HOMEBREW_PREFIX@@/opt/|$opt/|g" -e "s|-L[^ ]*|-L$r/stubs|g" \
        "$pc" > "pc/${pc##*/}"
done
for lib in "$opt"/{nettle,gmp,dtc,glib,gettext,pcre2,pixman,libslirp,libepoxy-angle,virglrenderer,libpng,libangle,zstd,jpeg-turbo}/lib/*.dylib; do
    name=${lib##*/}
    [[ -f $lib && ( $name != *.[0-9]*.dylib || $name == *-2.0.dylib ) ]] || continue
    xcrun tapi stubify -o tmp/lib.tbd "$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$lib")"
    sed -e 's|@@HOMEBREW_PREFIX@@/opt/virglrenderer/lib/libvirglrenderer.1.dylib|@loader_path/renderer.dylib|g' -e 's|@@HOMEBREW_PREFIX@@/opt/|@loader_path/../opt/|g' tmp/lib.tbd > stubs/"${name%.dylib}".tbd
done

mkdir build
cd build
../src/configure --prefix="$r/out" --python="$r/python/bin/python3" --cc=clang --host-cc=clang \
  --target-list=aarch64-softmmu --enable-hvf --disable-tcg --disable-pvg --disable-rust \
  --disable-download --disable-tests --disable-docs --disable-debug-info --disable-werror \
  --disable-bsd-user --disable-guest-agent --disable-sdl --disable-gtk --disable-curses \
  --disable-nettle --disable-libssh --disable-gnutls --disable-libusb --disable-vde --disable-tools \
  --enable-cocoa --enable-opengl --enable-virglrenderer --enable-pixman --enable-slirp \
  --enable-fdt=system --enable-trace-backends=log,simple --enable-malloc=system \
  --extra-cflags="-DAPERTURE_HVF_RECLAIM -I$opt/libangle/include -I$opt/libepoxy-angle/include -I$opt/virglrenderer/include -I$opt/dtc/include" \
  --extra-ldflags="-L$r/stubs -Wl,-rpath,@loader_path/../opt/libangle/lib -Wl,-rpath,@loader_path/../opt/libepoxy-angle/lib -Wl,-rpath,@loader_path/../opt/virglrenderer/lib"

ninja -j3 qemu-system-aarch64-unsigned
cp -X qemu-system-aarch64-unsigned "$bin"
codesign --force -s - --entitlements ../src/accel/hvf/entitlements.plist "$bin"
