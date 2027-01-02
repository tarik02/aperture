#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec ./aperture run --vm . --demo "$@"
