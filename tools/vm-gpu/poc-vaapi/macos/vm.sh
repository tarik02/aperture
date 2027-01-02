#!/bin/bash
# vm.sh start|stop|ssh CMD|get FILE TO: an arm64 Linux guest under the kit's QEMU with the patched renderer.
# Hold /tmp/ap-measure.lock while it runs.
set -u
D=$(cd "$(dirname "$0")" && pwd)
case $1 in
start)
    cd "$D/kit" || exit 1
    env ${POC_ENV:-} POC_VIDEO=1 nohup ./bridge/qemu-system-aarch64 -L opt/qemu-virgl/share/qemu \
        -display cocoa,gl=es -machine virt,accel=hvf -cpu host -smp "${CPUS:-4}" -m "${MEM:-4096}" \
        -name Aperture-VAAPI-POC -no-reboot -nodefaults -serial "file:$D/guest.log" \
        -device virtio-gpu-gl-pci,blob=on,hostmem=1G,blob-alignment=on \
        -kernel "$D/kernel" -initrd "$D/initrd" -append "console=ttyAMA0 panic=1 vt.global_cursor_default=0" \
        -drive "file=$D/arm.ext4,format=raw,if=none,id=root" -device virtio-blk-pci,drive=root \
        -device virtio-net-pci,netdev=n,romfile= -netdev user,id=n,hostfwd=tcp:127.0.0.1:22396-:22 \
        >"$D/vm.log" 2>&1 </dev/null &
    echo $! >"$D/vm.pid"
    for _ in $(seq 40); do
        "$D/vm.sh" ssh true 2>/dev/null && exit 0
        sleep 1
    done
    tail -n 30 "$D/vm.log"; tail -n 30 "$D/guest.log"
    exit 1
    ;;
stop)
    "$D/vm.sh" ssh 'sync; mount -o remount,ro / 2>/dev/null; true' 2>/dev/null
    kill "$(cat "$D/vm.pid")" 2>/dev/null
    rm -f "$D/vm.pid"
    sleep 1
    ;;
ssh)
    shift
    exec ssh -q -i "$D/key" -p 22396 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        -o ConnectTimeout=3 -o BatchMode=yes root@127.0.0.1 ". /etc/profile; $*"
    ;;
get)
    scp -O -q -i "$D/key" -P 22396 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "root@127.0.0.1:$2" "$3"
    ;;
esac
