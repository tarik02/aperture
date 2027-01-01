#!/usr/bin/env bash
set -euo pipefail

src=$(cd "$(dirname "$0")" && pwd)
case "${1:-}:$(uname -sm)" in
    'host:Linux x86_64') target=windows-amd64; build=windows/portable.sh ;;
    'host:Darwin arm64') target=darwin-arm64; build=macos-qemu/portable.sh ;;
    'guest:Linux x86_64') target=linux-amd64; build=guest.sh ;;
    'guest:Linux aarch64') target=linux-arm64; build=guest.sh ;;
    *) echo 'Usage: archive.sh host|guest OUTPUT_DIRECTORY' >&2; exit 1 ;;
esac
version=$(sed -n 's/^version = "\([^" ]*\)"$/\1/p' "$src/../../Cargo.toml")
[[ $version =~ ^[0-9][a-zA-Z0-9.+-]*$ ]]
out="${2:?pass a release directory}/v$version"
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bash "$src/$build" "$work/kit"
export COPYFILE_DISABLE=1
pack() {
    local file="$out/aperture-vm-$1-$version-$target.tar.zst"
    if [[ $target == darwin-* ]]; then
        tar -C "$2" -cf - .
    else
        tar -C "$2" --sort=name --mtime=@1 --owner=0 --group=0 --numeric-owner -cf - .
    fi | zstd -3 -T2 -o "$file"
    zstd -t "$file"
    du -h "$file"
}

if [[ $1 == host ]]; then
    pack host "$work/kit"
else
    for part in boot session mesa runner; do
        pack "$part" "$work/kit/$part"
    done
fi
cd "$out"
if command -v sha256sum >/dev/null; then
    sha256sum aperture-vm-*.tar.zst > SHA256SUMS
else
    shasum -a 256 aperture-vm-*.tar.zst > SHA256SUMS
fi
cat SHA256SUMS
