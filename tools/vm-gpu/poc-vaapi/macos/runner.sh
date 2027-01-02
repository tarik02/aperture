#!/bin/bash
# runner.sh prepare KIT|start|stop: Aperture's own session (compositor, Chromium, runner) without the
# private bridge, so that the runner finds vah264enc by itself. `prepare` needs vm.sh's guest running.
set -eu
D=$(cd "$(dirname "$0")" && pwd)
R=$D/real
case $1 in
prepare)
    kit=$2
    rm -rf "$R"
    mkdir -p "$R/initrd"
    # The patched Mesa with all that it needs, in place of the kit's graphics disk.
    "$D/vm.sh" ssh 'cd /root; rm -rf m mesa.sqfs; mkdir -p m/nix/store; cp -a $(nix path-info -r /root/result) m/nix/store/
        nix shell nixpkgs#squashfsTools -c mksquashfs m mesa.sqfs -comp zstd -quiet -no-progress -all-root; ls -la mesa.sqfs'
    "$D/vm.sh" get /root/mesa.sqfs "$R/mesa.sqfs"
    cd "$R/initrd"
    gunzip -c "$kit/initrd" | cpio -idm 2>/dev/null
    python3 - init <<'P'
import sys
s = open(sys.argv[1]).read()
for old, new in [
    # Chromium draws through VirGL, as in the mode with textures.
    ('  if [ -n "$pool" ] || [ -n "$APERTURE_BRIDGE_KEY" ]; then\n    sed', '  if true; then\n    sed'),
    ('  export VIRGL_DEBUG=nocoherent\n  if', '  export VIRGL_DEBUG=nocoherent APERTURE_VM_HZ=60 RUST_LOG=info\n'
     '  export LIBVA_DRIVERS_PATH=/$mesa/lib/dri LIBVA_DRIVER_NAME=virtio_gpu ${TIMELINE:+POC_VIRGL_TIMELINE=1}\n  if'),
]:
    assert s.count(old) == 1, old
    s = s.replace(old, new)
open(sys.argv[1], 'w').write(s)
P
    find . | cpio -o -H newc 2>/dev/null | gzip >"$R/initrd.gz"
    cp "$kit/kernel" "$R/kernel"
    ln -sfn "$kit/session.sqfs" "$R/session.sqfs"
    ln -sfn "$kit/runner.sqfs" "$R/runner.sqfs"
    ;;
start)
    umask 077
    { openssl rand -hex 32 | tr -d '\n'; printf 00000; } >"$R/auth"
    truncate -s 4096 "$R/auth" 2>/dev/null || dd if=/dev/null of="$R/auth" bs=1 seek=4096 2>/dev/null
    cd "$D/kit"
    drives=()
    i=0
    for f in session.sqfs mesa.sqfs auth runner.sqfs; do
        drives+=(-drive "file=$R/$f,format=raw,if=none,id=d$i,readonly=on" -device "virtio-blk-pci,drive=d$i")
        i=$((i + 1))
    done
    env ${POC_ENV:-} POC_VIDEO=1 nohup ./bridge/qemu-system-aarch64 -L opt/qemu-virgl/share/qemu \
        -display cocoa,gl=es -machine virt,accel=hvf -cpu host -smp "${CPUS:-2}" -m "${MEM:-3072}" \
        -name Aperture-VAAPI-POC -no-reboot -nodefaults -serial "file:$R/guest.log" \
        -device virtio-gpu-gl-pci,blob=on,hostmem=1G,blob-alignment=on \
        -kernel "$R/kernel" -initrd "$R/initrd.gz" \
        -append "console=ttyAMA0 quiet panic=1 vt.global_cursor_default=0 ${TIMELINE:+TIMELINE=1}" "${drives[@]}" \
        -device virtio-net-pci,netdev=n,romfile= -netdev user,id=n,hostfwd=tcp:127.0.0.1:22397-:7900 \
        >"$R/vm.log" 2>&1 </dev/null &
    echo $! >"$R/vm.pid"
    token=$(head -c 64 "$R/auth")
    for _ in $(seq 60); do
        curl -sf -m 2 -H "Authorization: Bearer $token" http://127.0.0.1:22397/targets >/dev/null && exit 0
        sleep 1
    done
    exit 1
    ;;
stop)
    kill "$(cat "$R/vm.pid")" 2>/dev/null || true
    rm -f "$R/vm.pid" "$R/auth"
    ;;
esac
