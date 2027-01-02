#!/bin/bash
# killed.sh N: guests that are killed in the middle of encodes, N times three at once. Beside vm.sh, with the VM
# started by POC_ENV="POC_VIDEO_ASYNC=1 MallocScribble=1 MallocPreScribble=1", so that QEMU crashes, or the last
# stream is wrong, if anything is written to memory that was freed.
cd "$(dirname "$0")" || exit 1
pid=$(cat vm.pid)
# The bench goes by the name of its wrapped program, cut off after 15 letters.
./vm.sh ssh ". /root/env.sh; for i in \$(seq $1); do for n in 1 2 3; do
    POC_VIRGL_TIMELINE=1 vaapi-bench -t 20 -w 3840 -h 2160 -e vah264enc >/dev/null 2>&1 & done
    sleep 1.\$((RANDOM % 900 + 100)); pkill -9 -x .vaapi-bench-wr && echo -n .; wait; done 2>/dev/null; echo
    vaapi-bench -n 300 -k 60 -e vah264enc -o /root/after.h264 2>/dev/null"
kill -0 "$pid" && echo "QEMU is the one it was"
echo "contexts that went with pictures on their way: $(grep -c 'went with their context' vm.log)"
grep 'let go of\|rror\|no picture' vm.log | sort | uniq -c
