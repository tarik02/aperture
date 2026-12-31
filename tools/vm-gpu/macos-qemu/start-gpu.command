#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec ./aperture run --vm . --host-encode --gpu-frames --demo "$@"
