#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
umask 022

# Also used by the manual kits, whose OCI root already contains the runner.
package_guest() (
    local src=$1 packages=$2 graphics=$3 k=$4 replacement=$5
    shift 5
    local stage rd module i=0 path
    stage=$(mktemp -d ./guest.XXXXXX)
    trap 'chmod -R u+w "$stage"; rm -rf "$stage"' EXIT
    rd=$stage/rd
    mkdir -p "$rd"/{bin,dev,sys,proc,mods,rw,guest,graphics,session,runner}
    install -m 755 "$packages/usr/bin/busybox" "$rd/bin/busybox"
    ln -s busybox "$rd/bin/sh"
    install -m 644 "$src/../windows/demo.html" "$rd/demo.html"
    install -m 755 "$src/init" "$rd/init"
    install -m 644 "$src/../pool" "$src/../tenant" "$rd/"
    set -- "$@" zram
    if [[ -n $replacement && $replacement != --split ]]; then
        install -m 755 "$replacement" "$rd/new-runner"
    fi
    [[ -L $packages/lib ]] || ln -s usr/lib "$packages/lib"
    depmod -b "$packages" "$k"
    for module in "$@"; do
        modprobe -d "$packages" -S "$k" --show-depends "$module"
    done | awk '$1 == "insmod" && !seen[$2]++ {print $2}' | while read -r module; do
        i=$((i + 1))
        xz -dc "$module" > "$rd/mods/$(printf '%02d' "$i").ko"
    done
    (
        cd "$rd"
        find . -exec touch -h -d @0 {} +
        find . -print0 | sort -z | cpio --null -o -H newc --owner=0:0 --reproducible
    ) | gzip -n -9 >initrd

    local args=(-all-root -no-xattrs -comp zstd -Xcompression-level 15 -b 1M -processors 2 -noappend -no-progress)
    export SOURCE_DATE_EPOCH=0
    if [[ $replacement != --split ]]; then
        # Only store objects, never the local store's db, locks or .links index.
        mkdir -p "$stage/mesa/nix/store"
        for path in "$graphics"/nix/store/*; do
            [[ ${path##*/} =~ ^[a-z0-9]{32}- && $path != *.lock ]] || continue
            [[ -e root/nix/store/${path##*/} ]] || cp -a --no-preserve=links --reflink=auto "$path" "$stage/mesa/nix/store/"
        done
        for path in "$stage"/mesa/nix/store/*-mesa-26.*; do
            chmod u+w "$path/lib" "$path/share/vulkan/icd.d"
            find "$path/lib" -name 'libvulkan_*.so' ! -name libvulkan_virtio.so -delete
            find "$path/share/vulkan/icd.d" -name '*.json' ! -name 'virtio_icd.*' -delete
        done
        mksquashfs "$stage/mesa" mesa.sqfs "${args[@]}"
    fi
    mksquashfs "$(realpath root)" session.sqfs "${args[@]}"
    local disks=(session.sqfs mesa.sqfs)
    if [[ $replacement == --split ]]; then
        mksquashfs runner runner.sqfs "${args[@]}"
        disks+=(runner.sqfs)
    fi
    sha256sum kernel initrd "${disks[@]}" >guest.sha256
)

if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return; fi

src=$(cd "$(dirname "$0")" && pwd)
source "$src/mesa.sh"
case $(uname -sm) in
    'Linux x86_64')
        arch=amd64
        packages=tools
        graphics=stack
        pack=windows/package.sh
        ;;
    'Linux aarch64')
        arch=arm64
        packages=t7
        graphics=m2
        pack=macos-qemu/guest.sh
        ;;
    *) echo 'Build the guest on Linux amd64 or arm64' >&2; exit 1 ;;
esac

mkdir "${1:?pass a new output directory}"
out=$(cd "$1" && pwd)
mkdir "$out"/{boot,session,mesa,runner}
work=$(mktemp -d)
trap 'chmod -R u+w "$work"; rm -rf "$work"' EXIT
if [[ -n ${APERTURE_VM_MESA_DIR:-} ]]; then
    mesa_dir=$(cd "$APERTURE_VM_MESA_DIR" && pwd)
else
    mesa_dir=$work/mesa
    bash "$src/mesa.sh" "$mesa_dir"
fi
cd "$work"
[[ -s $mesa_dir/complete-paths ]]
cp --reflink=auto "$mesa_dir/mesa.sqfs" mesa.sqfs
# Let the manual-kit entry points check the actual packed drivers.
unsquashfs -no-progress -d "$graphics" mesa.sqfs "${mesa#/}/lib/dri" "${mesa#/}/lib/libvulkan_virtio.so"

nix build "$src/../..#aperture-vm-session" --out-link session-pkg --print-build-logs
nix build "$src/../..#aperture-vm-runner" --out-link runner-pkg --print-build-logs

mkdir -p root/{bin,data,tmp,run,nix/store} runner/{bin,nix/store}
cp -a session-pkg/etc root/
cp -a session-pkg/bin/chromium root/bin/
ln -s "$mesa" root/run/opengl-driver
ln -s "$(realpath runner-pkg)/bin/aperture-runner" runner/bin/aperture-runner
# The runner disk contains just the wrapper and binaries. Keep the stable
# runtime (including ffmpeg, GStreamer and the browser) on the session disk.
cp -a --no-preserve=links --reflink=auto "$(realpath runner-pkg)" runner/nix/store/
nix path-info -r "$(realpath session-pkg)" "$(realpath runner-pkg)" | sort -u | comm -23 - "$mesa_dir/complete-paths" > paths
while read -r path; do
    [[ $path -ef session-pkg || $path -ef runner-pkg ]] && continue
    cp -a --no-preserve=links --reflink=auto "$path" root/nix/store/
done < paths

grep "_${arch}\.deb$" "$src/guest-packages.txt" > "$out/boot/guest-packages.txt"
while read -r digest object name; do
    curl -fsSL --retry 3 "https://snapshot.debian.org/file/$object" -o "$name"
    echo "$digest  $name" | sha256sum --check -
    dpkg-deb -x "$name" "$packages"
done < "$out/boot/guest-packages.txt"

bash "$src/$pack" --split
sha256sum --check guest.sha256
mv kernel initrd "$out/boot/"
for disk in session mesa runner; do
    mv "$disk.sqfs" "$out/$disk/"
done
cp -r "$packages/usr/share/doc" "$out/boot/debian-notices"
find "$out/boot/debian-notices" -type l -delete
