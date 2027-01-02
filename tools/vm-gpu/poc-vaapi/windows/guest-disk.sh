#!/bin/bash
# guest-disk.sh KEY.pub FLAKE: on x86-64 Linux with Nix, root.sqfs with the patched Mesa, the bench and sshd. It is
# read-only, so the VM can be ended at any moment, and never powers itself off.
set -eu
key=$(realpath "$1") flake=$(realpath "$2")
N=github:NixOS/nixpkgs/c4761e97a7a1219b83355ea42658cecc5f6d9b40
mkdir -p amd64 && cd amd64
nix build "path:$flake#mesa" "path:$flake#guest-tools" -o result
nix build $N#{bashInteractive,coreutils,gnugrep,gnused,gawk,findutils,openssh,util-linux,iproute2,procps,squashfsTools} -o base
rm -rf root && mkdir -p root/{bin,dev,proc,sys,tmp,run,root/.ssh,etc/ssh,var/empty,usr/bin,nix/store}
links=(result result-1 base base-[0-9]*)
nix-store -qR $(readlink -f "${links[@]}") | sort -u >paths
cp -a $(cat paths) root/nix/store/
B=$(readlink -f base)/bin/bash M=$(readlink -f result) T=$(readlink -f result-1)
P=$T/bin; for l in base base-[0-9]*; do P=$P:$(readlink -f $l)/bin:$(readlink -f $l)/sbin; done
ln -s "$B" root/bin/sh; ln -s "$B" root/bin/bash
cat >root/etc/profile <<X
export PATH=$P HOME=/root FONTCONFIG_FILE=/dev/null
export __EGL_VENDOR_LIBRARY_FILENAMES=$M/share/glvnd/egl_vendor.d/50_mesa.json GBM_BACKENDS_PATH=$M/lib/gbm
export LIBVA_DRIVERS_PATH=$M/lib/dri LIBVA_DRIVER_NAME=virtio_gpu VIRGL_DEBUG=nocoherent LD_LIBRARY_PATH=$M/lib
X
printf 'root:x:0:0::/root:/bin/bash\nsshd:x:74:74::/var/empty:/bin/sh\n' >root/etc/passwd
echo 'root:x:0:' >root/etc/group
cp "$key" root/root/.ssh/authorized_keys
ssh-keygen -q -t ed25519 -N '' -f root/etc/ssh/host
cat >root/init <<X
#!/bin/sh
. /etc/profile
mount -t proc proc /proc; mount -t sysfs sys /sys; ln -sfn /proc/self/fd /dev/fd
mkdir -p /dev/pts /dev/shm; mount -t devpts devpts /dev/pts; mount -t tmpfs tmpfs /dev/shm; mount -t tmpfs tmpfs /run; mount -t tmpfs tmpfs /tmp
ip link set lo up; ip link set eth0 up; ip addr add 10.0.2.15/24 dev eth0; ip route add default via 10.0.2.2
printf 'UsePAM no\nHostKey /etc/ssh/host\nPermitRootLogin prohibit-password\n' >/run/sshd_config
mkdir -p /run/sshd; \$(command -v sshd) -f /run/sshd_config
echo "guest is up"
while :; do sleep 1000; done
X
chmod 755 root/init
rm -f root.sqfs; $(for l in base base-*; do ls "$(readlink -f $l)/bin/mksquashfs" 2>/dev/null; done | head -1) root root.sqfs -all-root -comp zstd -quiet -no-progress
ls -la root.sqfs; chmod -R u+w root; rm -rf root
