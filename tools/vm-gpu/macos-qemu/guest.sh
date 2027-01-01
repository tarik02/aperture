#!/usr/bin/env bash
set -euo pipefail

src=$(cd "$(dirname "$0")" && pwd)
source "$src/../guest.sh"
k=$(basename t7/usr/lib/modules/*)
if [[ ${1:-} == --split ]]; then
    [[ -L runner/bin/aperture-runner ]]
else
    [[ -L root/bin/aperture-runner ]]
fi
[[ -f m2/nix/store/wdx1npjfcx030xp7qn67xw4v92s40k18-mesa-26.2.5/lib/libvulkan_virtio.so ]]
cp "t7/usr/lib/modules/$k/vmlinuz" kernel
package_guest "$src" t7 m2 "$k" "${1:-}" virtio_pci virtio_blk virtio_net virtio_gpu squashfs overlay tun of_pmem nd_pmem virtio_balloon
