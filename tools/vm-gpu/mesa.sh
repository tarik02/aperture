#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
umask 022

case $(uname -sm) in
    'Linux x86_64') mesa=/nix/store/1q1p6fz6s8988rgymvxx5m4hsimwz4hc-mesa-26.3.3 ;;
    'Linux aarch64') mesa=/nix/store/wdx1npjfcx030xp7qn67xw4v92s40k18-mesa-26.2.5 ;;
    *) echo 'Build Mesa on Linux amd64 or arm64' >&2; exit 1 ;;
esac
if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return; fi

mkdir "${1:?pass a new output directory}"
out=$(cd "$1" && pwd)
work=$(mktemp -d)
trap 'chmod -R u+w "$work"; rm -rf "$work"' EXIT
cd "$work"
store="local?root=$work/cache"
nix copy --from https://cache.nixos.org --to "$store" "$mesa"

# Python is referenced only by the two Mesa control scripts in bin/. Take
# the full closure of the other references, not a subtraction of Python's.
nix-store --store "$store" -q --references "$mesa" | grep -Fxv "$mesa" | grep -v -- '-python3-' > refs
mapfile -t refs < refs
nix path-info --store "$store" -r "${refs[@]}" | sort -u > paths

copy=(cp -a --no-preserve=links --reflink=auto)
mkdir -p "disk$mesa"/{lib,share/vulkan/icd.d}
"${copy[@]}" "cache$mesa"/lib/{libEGL_mesa.so*,libGLX_mesa.so*,dri,gbm,libgallium-*.so,libvulkan_virtio.so} "disk$mesa/lib/"
"${copy[@]}" "cache$mesa"/share/{glvnd,drirc.d} "disk$mesa/share/"
"${copy[@]}" "cache$mesa"/share/vulkan/icd.d/virtio_icd.*.json "disk$mesa/share/vulkan/icd.d/"

# Only complete store paths can be omitted from the session disk. Gallium
# links libLLVM directly, but the static archives and plugins aren't needed.
while read -r path; do
    if [[ $path == *-llvm-*-lib ]]; then
        mkdir -p "disk$path/lib"
        "${copy[@]}" "cache$path"/lib/libLLVM*.so* "disk$path/lib/"
    else
        "${copy[@]}" "cache$path" disk/nix/store/
        echo "$path"
    fi
done < paths > "$out/complete-paths"

SOURCE_DATE_EPOCH=0 mksquashfs disk "$out/mesa.sqfs" -all-root -no-xattrs -comp zstd -Xcompression-level 15 -b 1M -processors 2 -noappend -no-progress
