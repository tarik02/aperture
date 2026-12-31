#!/usr/bin/env bash
set -euo pipefail

src=$(cd "$(dirname "$0")" && pwd)
k=$(basename tools/usr/lib/modules/*)
[[ -f tools/boot/vmlinuz-$k && -L root/bin/aperture-runner ]]
bins=(root/nix/store/*-aperture-unwrapped-*/bin/aperture-runner)
[[ ${#bins[@]} == 1 && -f ${bins[0]} ]] || {
    echo 'Expected one unwrapped runner in the session image' >&2
    exit 1
}
if ! grep -aq APERTURE_BRIDGE_KEY "${1:-${bins[0]}}"; then
    echo 'Expected an unwrapped Linux x64 runner built with the GPU bridge' >&2
    exit 1
fi
mesa=(stack/nix/store/*-mesa-26.*)
[[ ${#mesa[@]} == 1 && -f ${mesa[0]}/lib/dri/virtio_gpu_dri.so ]] || {
    echo 'Expected one Mesa 26 build with the VirGL driver' >&2
    exit 1
}
[[ -L tools/lib ]] || ln -s usr/lib tools/lib
depmod -b tools "$k"
cp "tools/boot/vmlinuz-$k" kernel

stage=$(mktemp -d ./guest.XXXXXX)
trap 'rm -rf "$stage"' EXIT
rd=$stage/rd
mkdir -p "$rd"/{bin,dev,sys,proc,mods,rw,guest,graphics,session}
cp tools/usr/bin/busybox "$rd/bin/"
ln -s busybox "$rd/bin/sh"
cp "$src/demo.html" "$rd/demo.html"
install -m 755 "$src/init" "$rd/init"
if [[ -n ${1:-} ]]; then install -m 755 "$1" "$rd/new-runner"; fi
for m in virtio_blk virtio_net virtio_gpu squashfs overlay tun; do
    modprobe -d tools -S "$k" --show-depends "$m"
done | awk '$1 == "insmod" && !seen[$2]++ {print $2}' | while read -r module; do
    i=$(( ${i:-0} + 1 ))
    xz -dc "$module" > "$rd/mods/$(printf '%02d' "$i").ko"
done
(cd "$rd"; find . | cpio -o -H newc --owner=0:0) | gzip -1 >initrd

args=(-all-root -comp zstd -Xcompression-level 3 -b 256K -processors 2 -noappend -no-progress)
mksquashfs root session.sqfs "${args[@]}"
mksquashfs stack mesa.sqfs "${args[@]}" -e nix/var
sha256sum kernel initrd session.sqfs mesa.sqfs >guest.sha256
