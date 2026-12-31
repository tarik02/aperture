#!/usr/bin/env bash
set -euo pipefail

src=$(cd "$(dirname "$0")" && pwd)
source "$src/../guest.sh"
k=$(basename tools/usr/lib/modules/*)
if [[ ${1:-} == --split ]]; then
    bins=(runner/nix/store/*-aperture-vm-runner-*/libexec/aperture-runner)
    [[ -L runner/bin/aperture-runner ]]
else
    bins=(root/nix/store/*-aperture-unwrapped-*/bin/aperture-runner)
    [[ -L root/bin/aperture-runner && ${#bins[@]} == 1 && -f ${bins[0]} ]]
    if [[ -n ${1:-} ]]; then bins=("$1"); fi
fi
if [[ ${#bins[@]} != 1 ]] || ! grep -aq APERTURE_BRIDGE_KEY "${bins[0]}"; then
    echo 'Expected an unwrapped Linux x64 runner built with the GPU bridge' >&2
    exit 1
fi
mesa=(stack/nix/store/*-mesa-26.*)
[[ ${#mesa[@]} == 1 && -f ${mesa[0]}/lib/dri/virtio_gpu_dri.so ]] || {
    echo 'Expected one Mesa 26 build with the VirGL driver' >&2
    exit 1
}
cp "tools/boot/vmlinuz-$k" kernel
package_guest "$src" tools stack "$k" "${1:-}" virtio_blk virtio_net virtio_gpu squashfs overlay tun
