#!/bin/bash
set -euo pipefail
umask 077

if [[ $# != 1 || -e $1 || -L $1 || $(uname -sm) != 'Darwin arm64' ]]; then
    echo 'Usage on Apple Silicon: bash portable.sh NEW_HOST_DIRECTORY' >&2
    exit 1
fi
dest=$1
src=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
major=$(sw_vers -productVersion | cut -d. -f1)
if (( major >= 27 )); then
    export MACOSX_DEPLOYMENT_TARGET=27.0
fi
(cd "$work" && python3 "$src/host.py")

kit=$work/kit
mkdir -p "$kit/LICENSES/aperture" "$kit/provenance/aperture"
cp "$src/../../../LICENSE" "$kit/LICENSES/aperture/"
if [[ -f $kit/hvf-reclaim-v1 ]]; then
    cp "$src"/{qemu-hvf.patch,reclaim.sh,reclaim.json} "$kit/provenance/aperture/"
fi
cp "$src"/{bottles.json,host.py,bridge.sh,portable.sh,angle.c,capture.c,metal.m,sink.c,sink.h} "$kit/provenance/aperture/"
cat > "$kit/provenance/aperture/SOURCES.txt" <<'END'
Private build only. This is not a complete corresponding-source distribution.
See opt/*/{INSTALL_RECEIPT.json,sbom.spdx.json} for upstream versions and sources,
including source.scm_revision and source.tap_git_head for the milesbuckton tap.
Aperture relocates, patches and signs the binaries and builds a private GL adapter.
See host.py and bridge.sh for the changes; bottles.json pins the upstream archives.
END

# Golden Gate bottles can be repackaged on older macOS builders, but not run there.
if (( major >= 27 )); then
    (
        cd "$kit"
        export DYLD_LIBRARY_PATH="$PWD/opt/vulkan-loader/lib"
        export VK_DRIVER_FILES="$PWD/kosmic.json" VK_ICD_FILENAMES="$PWD/kosmic.json"
        ./bridge/qemu-system-aarch64 --version
        ./opt/qemu-virgl/bin/qemu-system-aarch64 --version
    )
else
    echo 'Skipping QEMU --version: runtime needs macOS 27 or later.' >&2
fi

mkdir -- "$dest"
cp -R "$kit/." "$dest/"
