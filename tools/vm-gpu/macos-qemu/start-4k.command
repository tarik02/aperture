#!/bin/sh
set -eu
cd "$(dirname "$0")"
export APERTURE_ENCODER_APM2=1
exec ./aperture run --vm . --host-encode --shared-frames --demo
