#!/usr/bin/env bash
# run.sh start|stop|ssh CMD|get FILE TO|host CMD: the guest of flake.nix on a Linux host with an Intel GPU.
# DIR holds what `nix build -o result` left, and the key.
set -eu
DIR=${DIR:-$PWD}
cd "$DIR"
qemu_pid() { cat vm.pid; }
case $1 in
start)
    export QEMU_KERNEL_PARAMS="console=ttyS0"
    export LIBVA_DRIVER_NAME=iHD LIBVA_DRIVERS_PATH="$DIR/result-3/lib/dri"
    export VIRGL_LOG_LEVEL=info TMPDIR="$DIR/tmp" USE_TMPDIR=0
    mkdir -p tmp
    # Only QEMU gets the shim, which the script below execs.
    run=$(echo result/bin/run-*-vm)
    sed "s|^exec |exec env LD_PRELOAD=$DIR/result-1/lib/video-shim.so:$DIR/result-4/lib/libvirglrenderer.so.1 nice -n 5 |" "$run" >vm.sh
    nohup bash vm.sh ${QEMU_EXTRA:-} -pidfile "$DIR/vm.pid" >vm.log 2>&1 </dev/null &
    for _ in $(seq 60); do
        "$0" ssh true 2>/dev/null && exit 0
        sleep 1
    done
    tail -40 vm.log
    exit 1
    ;;
stop) kill "$(qemu_pid)" && rm -f vm.pid ;;
ssh)
    shift
    exec ssh -q -i key -p 22395 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        -o ConnectTimeout=2 -o BatchMode=yes root@127.0.0.1 "$@"
    ;;
get)
    scp -q -i key -P 22395 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "root@127.0.0.1:$2" "$3"
    ;;
host)
    shift
    LIBVA_DRIVER_NAME=iHD LIBVA_DRIVERS_PATH="$DIR/result-3/lib/dri" PATH="$DIR/result-2/bin:$PATH" \
        exec nice -n 5 bash -c "$*"
    ;;
esac
