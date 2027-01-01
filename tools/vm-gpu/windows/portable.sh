#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || -e $1 || -L $1 ]]; then
    echo 'Usage: portable.sh NEW_HOST_DIRECTORY' >&2
    exit 1
fi
dest=$1
here=$(cd "$(dirname "$0")" && pwd)
bridge=$here/../winq4
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fetch() {
    curl --fail --silent --show-error --location --retry 3 -o "$work/$1" "$3"
    (cd "$work" && echo "$2  $1" | sha256sum --check -)
}

llvm='llvm-mingw-20261215-ucrt-ubuntu-22.04-x86_64'
fetch llvm.tar.xz 7f4e94c4c3a22644d55d161c15c3c0cb4aae2373a83af87e460bb8c0af7058be \
    "https://github.com/mstorsjo/llvm-mingw/releases/download/20261215/$llvm.tar.xz"
tar -xJf "$work/llvm.tar.xz" -C "$work"
python3 -m venv "$work/venv"
export PATH="$work/venv/bin:$work/$llvm/bin:$PATH"
python -m pip --isolated install --no-cache-dir --only-binary=:all: --require-hashes -r "$bridge/requirements.txt"
out=$work/build
bash "$bridge/build.sh" "$out"

winq=https://github.com/omacom/try-omarchy-windows/releases/download/v1.0.0
fetch portable.zip c8207fc496b50cfeebd8eaa242d09672fe4e0436f7a5af9f619443eb1d5710cc \
    "$winq/winq-emu-alpha10-portable.zip"
kit=$work/kit
unzip -q "$work/portable.zip" -d "$kit"
cp "$out/libvirglrenderer-1.dll" "$kit/bin/"
cp "$out/host-encoder.exe" "$kit/"

licenses=$kit/LICENSES/aperture
mkdir -p "$licenses/llvm-mingw"
cp "$here/../../../LICENSE" "$out/virglrenderer-COPYING" "$licenses/"
tar -xOf "$out/winq.tgz" try-omarchy-windows-1.0.0/LICENSE > "$licenses/try-omarchy-windows-LICENSE"
cp "$work/$llvm"/{LICENSE.TXT,x86_64-w64-mingw32/share/mingw32/COPYING*} "$licenses/llvm-mingw/"
cp "$out"/{encode/nvEncodeAPI.h,ucrt64/include/EGL/eglplatform.h,ucrt64/include/KHR/khrplatform.h} "$licenses/"

src=$kit/provenance/aperture
mkdir -p "$src"/{winq4,encode}
cp "$here/portable.sh" "$src/"
cp "$bridge"/{bridge.h,consumer.h,producer.c,helper.patch,renderer.patch,exports.def,cross,build.sh,requirements.txt} "$src/winq4/"
cp "$here"/../encode/{server,windows}.c "$src/encode/"
cat > "$src/SOURCES.txt" <<EOF
Private build only. This is not a complete corresponding-source distribution.
README.txt and provenance/runtime-manifest.json describe the original WINQ archive.
Aperture replaces bin/libvirglrenderer-1.dll and adds host-encoder.exe (APG1).
See winq4/build.sh for pinned inputs and patches. See portable.sh for toolchain and ZIP.

Upstream QEMU, firmware, VirGL and build recipes:
$winq/winq-emu-alpha10-source.zip
SHA256 4991ab864011b982963634101d586c7e71d8dccfc9cdf7a5c9afc326a82ec8e1
MSYS2 dependencies: see ../msys2-packages.txt and https://repo.msys2.org/mingw/sources/
EOF
(cd "$kit" && sha256sum bin/libvirglrenderer-1.dll host-encoder.exe > provenance/aperture/SHA256SUMS)

mkdir -- "$dest"
cp -R "$kit/." "$dest/"
