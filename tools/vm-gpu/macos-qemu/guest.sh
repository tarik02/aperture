#!/usr/bin/env bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
k=$(basename t7/usr/lib/modules/*)
[[ -f t7/usr/lib/modules/$k/vmlinuz && -d root/nix/store && -L root/bin/aperture-runner ]]
[[ -f m2/nix/store/wdx1npjfcx030xp7qn67xw4v92s40k18-mesa-26.2.5/lib/libvulkan_virtio.so ]]
[[ -L t7/lib ]] || ln -s usr/lib t7/lib
depmod -b t7 "$k"
cp "t7/usr/lib/modules/$k/vmlinuz" kernel
stage=$(mktemp -d ./guest.XXXXXX)
trap 'rm -rf "$stage"' EXIT
rd=$stage/rd
mkdir -p "$rd"/{bin,dev,sys,proc,mods,rw,guest,graphics,session}
cp t7/usr/bin/busybox "$rd/bin/"
ln -s busybox "$rd/bin/sh"
cp "$src/../windows/demo.html" "$rd/demo.html"
install -m 755 "$src/init" "$rd/init"
if [[ -n ${1:-} ]]; then install -m 755 "$1" "$rd/new-runner"; fi
for m in virtio_pci virtio_blk virtio_net virtio_gpu squashfs overlay tun of_pmem nd_pmem; do
    modprobe -d t7 -S "$k" --show-depends "$m"
done | awk '$1 == "insmod" && !seen[$2]++ {print $2}' | while read -r module; do
    i=$(( ${i:-0} + 1 ))
    xz -dc "$module" > "$rd/mods/$(printf '%02d' "$i").ko"
done
(cd "$rd"; find . | cpio -o -H newc --owner=0:0) | gzip -1 >initrd
mkdir -p "$stage/mesa/nix/store"
for path in m2/nix/store/*; do
    [[ -d root/nix/store/${path##*/} ]] || cp -a "$path" "$stage/mesa/nix/store/"
done
find "$stage/mesa" -type d -exec chmod u+w {} +
for driver in lvp radeon; do
    rm -f "$stage"/mesa/nix/store/*-mesa-*/lib/libvulkan_"$driver"*
done
args=(-all-root -comp zstd -b 256K -processors 2 -noappend -no-progress)
mksquashfs "$stage/mesa" mesa.sqfs -Xcompression-level 5 "${args[@]}"
mksquashfs "$(realpath root)" session.sqfs -Xcompression-level 3 "${args[@]}"
sha256sum kernel initrd session.sqfs mesa.sqfs >guest.sha256
