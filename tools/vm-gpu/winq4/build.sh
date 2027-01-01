#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
mkdir "${1:?pass a new output directory}"
cd "$1"
mkdir src encode

cp "$here"/../encode/{windows.c,server.c} encode/
patch --batch --forward --fuzz=0 -d encode -p1 < "$here/helper.patch"
grep -q '"APG1"' encode/server.c
grep -q 'copy_generation' encode/windows.c

fetch() {
    curl --fail --silent --show-error --location --retry 2 -o "$1" "$3"
    echo "$2  $1" | sha256sum --check -
}

fetch winq.tgz a6c75dad0f9e972829692554ee68f564bb685c45148f04e3faac220d0de544d9 \
    https://codeload.github.com/omacom/try-omarchy-windows/tar.gz/refs/tags/v1.0.0
fetch renderer.tgz 7699ca0fc605b3cb37ca3678ac15208ddfa67f53d4483921505411bb672e80f2 \
    https://codeload.github.com/cmspam/winq-emu-virglrenderer/tar.gz/e80354b8f5a0dedc62374b905a181874682659cc
fetch epoxy.zst c6c6994e8ec49071f06cc1fae475406bdf17603d4687ad0bcac2e11078cfd7c8 \
    https://repo.msys2.org/mingw/ucrt64/mingw-w64-ucrt-x86_64-libepoxy-1.5.10-7-any.pkg.tar.zst
zstd -dc epoxy.zst | tar xf - ucrt64
mkdir -p ucrt64/include/{EGL,KHR}
fetch ucrt64/include/EGL/eglplatform.h 25b5391655effcf363a38fa00c3154f356a3eab3d35dc067847875513cf1e441 \
    https://raw.githubusercontent.com/KhronosGroup/EGL-Registry/main/api/EGL/eglplatform.h
fetch ucrt64/include/KHR/khrplatform.h 7b1e01aaa7ad8f6fc34b5c7bdf79ebf5189bb09e2c4d2e79fc5d350623d11e83 \
    https://raw.githubusercontent.com/KhronosGroup/EGL-Registry/main/api/KHR/khrplatform.h
fetch encode/nvEncodeAPI.h 4fe4094541ef0f8a13249d97a8692dc5f835a6e9dd42eeadb3e2f7321d54dc7e \
    https://raw.githubusercontent.com/FFmpeg/nv-codec-headers/n13.0.19.0/include/ffnvcodec/nvEncodeAPI.h

export PKG_CONFIG_LIBDIR="$PWD/ucrt64/lib/pkgconfig" PKG_CONFIG_PATH=
sed -i 's|^prefix=.*|prefix=${pcfiledir}/../..|' "$PKG_CONFIG_LIBDIR/epoxy.pc"
tar xzf winq.tgz --strip-components=3 try-omarchy-windows-1.0.0/runtime-build/patches/virglrenderer
tar xzf renderer.tgz --strip-components=1 -C src
for file in virglrenderer/*.patch "$here/renderer.patch"; do
    patch --batch --forward -d src -p1 < "$file"
done
cp "$here"/{producer.c,bridge.h,exports.def} src/src/
x86_64-w64-mingw32-clang -O3 -Wall -Iencode -I"$here" encode/{windows,server}.c \
    -lbcrypt -ld3d11 -ldxgi -ldxguid -lws2_32 -o host-encoder.exe
meson setup --cross-file "$here/cross" --buildtype=release -Dtests=false -Dvideo=false -Dvenus=false build src
ninja -C build -j"${JOBS:-2}" src/libvirglrenderer-1.dll
cp build/src/libvirglrenderer-1.dll .
cp src/COPYING virglrenderer-COPYING
sha256sum libvirglrenderer-1.dll host-encoder.exe
