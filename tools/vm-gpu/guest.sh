#!/usr/bin/env bash
set -euo pipefail

src=$(cd "$(dirname "$0")" && pwd)
case $(uname -sm) in
    'Linux x86_64')
        arch=amd64
        packages=tools
        graphics=stack
        mesa=1q1p6fz6s8988rgymvxx5m4hsimwz4hc-mesa-26.3.3
        pack=windows/package.sh
        ;;
    'Linux aarch64')
        arch=arm64
        packages=t7
        graphics=m2
        mesa=wdx1npjfcx030xp7qn67xw4v92s40k18-mesa-26.2.5
        pack=macos-qemu/guest.sh
        ;;
    *) echo 'Build the guest on Linux amd64 or arm64' >&2; exit 1 ;;
esac

mkdir "${1:?pass a new output directory}"
out=$(cd "$1" && pwd)
work=$(mktemp -d)
trap 'chmod -R u+w "$work"; rm -rf "$work"' EXIT
nix build "$src/../..#aperture-vm-root" --out-link "$work/runner" --print-build-logs
cd "$work"
mkdir -p root/{bin,data,tmp,run,nix/store}
cp -a runner/etc root/
ln -s "/nix/store/$mesa" root/run/opengl-driver
ln -s "$(realpath runner)/bin/aperture-runner" root/bin/aperture-runner
nix path-info -r "$(realpath runner)" > "$out/store-paths"
while read -r path; do
    cp -a --reflink=auto "$path" root/nix/store/
done < "$out/store-paths"
nix copy --from https://cache.nixos.org --to "local?root=$PWD/$graphics" "/nix/store/$mesa"

while read -r digest object name; do
    [[ $name == *_${arch}.deb ]] || continue
    curl -fsSL --retry 3 "https://snapshot.debian.org/file/$object" -o "$name"
    echo "$digest  $name" | sha256sum --check -
    dpkg-deb -x "$name" "$packages"
done < "$src/guest-packages.txt"

bash "$src/$pack"
sha256sum --check guest.sha256
mv kernel initrd session.sqfs mesa.sqfs guest.sha256 "$out/"
cp "$src/guest-packages.txt" "$out/"
cp -r "$packages/usr/share/doc" "$out/debian-notices"
find "$out/debian-notices" -type l -delete
