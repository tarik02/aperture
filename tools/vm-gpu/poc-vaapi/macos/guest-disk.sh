#!/bin/bash
# guest-disk.sh KEY.pub: on x86-64 Linux with Nix, an arm64 root with Nix and sshd in it as arm.ext4, from the
# binary cache alone. Mesa and the bench are then built inside the guest, see ../README.md.
key=$(realpath "$1")
set -eu
mkdir -p arm; cd arm
N=github:NixOS/nixpkgs/c4761e97a7a1219b83355ea42658cecc5f6d9b40
L=$N#legacyPackages.aarch64-linux
paths=$(for p in nix bashInteractive coreutils gnugrep gnused gawk findutils gnutar gzip xz cacert openssh util-linux iproute2 kmod curl procps strace git; do nix eval --raw "$L.$p.outPath"; echo; done; nix eval --raw "$L.cacert.out.outPath")
[ -d root ] || { mkdir root; nix copy --from https://cache.nixos.org --to "local?root=$PWD/root" --no-check-sigs $paths; }
echo "$paths" > root/paths
du -sh root
W=$PWD/work; rm -rf $W; mkdir -p $W/{bin,dev,proc,sys,tmp,root,etc/nix,etc/ssh,run,var/empty,usr/bin,work}
chmod -R u+w root 2>/dev/null || true
B=$(grep bash-interactive root/paths | head -1); C=$(grep -- -coreutils- root/paths|head -1); CA=$(grep cacert root/paths | tail -1)
P=$(grep -v '^$' root/paths | sed 's|$|/bin|' | paste -sd:)
ln -s $B/bin/bash $W/bin/sh; ln -s $B/bin/bash $W/bin/bash; ln -s $C/bin/env $W/usr/bin/env
cat > $W/etc/profile <<X
export PATH=/run/opengl-driver/bin:$P HOME=/root NIX_SSL_CERT_FILE=$CA/etc/ssl/certs/ca-bundle.crt SSL_CERT_FILE=$CA/etc/ssl/certs/ca-bundle.crt
export NIX_CONFIG="experimental-features = nix-command flakes
build-users-group =
sandbox = false"
X
echo "root:x:0:0:root:/root:/bin/bash
sshd:x:74:74::/var/empty:/bin/sh
nobody:x:65534:65534::/:/bin/sh" > $W/etc/passwd
echo "root:x:0:
nobody:x:65534:" > $W/etc/group
echo "nameserver 10.0.2.3" > $W/etc/resolv.conf; echo "127.0.0.1 localhost" > $W/etc/hosts
mkdir -p $W/root/.ssh; cp "$key" $W/root/.ssh/authorized_keys; chmod 700 $W/root $W/root/.ssh; chmod 600 $W/root/.ssh/authorized_keys
ssh-keygen -q -t ed25519 -N '' -f $W/etc/ssh/host
cat > $W/init <<X
#!/bin/sh
. /etc/profile
mount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev 2>/dev/null
ln -sfn /proc/self/fd /dev/fd; mkdir -p /dev/pts /dev/shm; mount -t devpts devpts /dev/pts; mount -t tmpfs tmpfs /dev/shm; mount -t tmpfs tmpfs /run
ip link set lo up; ip link set eth0 up; ip addr add 10.0.2.15/24 dev eth0; ip route add default via 10.0.2.2
echo "UsePAM no
HostKey /etc/ssh/host
PermitRootLogin prohibit-password
AcceptEnv *" > /run/sshd_config
mkdir -p /run/sshd; \$(command -v sshd) -f /run/sshd_config -E /run/sshd.log
echo "guest is up"
while :; do sleep 1000; done
X
chmod 755 $W/init
# store
mv root/nix $W/nix
rm -f arm.ext4; truncate -s 24G arm.ext4
# ownership to root
nix shell github:NixOS/nixpkgs/c4761e97a7a1219b83355ea42658cecc5f6d9b40#{e2fsprogs,fakeroot} -c fakeroot sh -c "chown -R 0:0 $W && mkfs.ext4 -q -d $W arm.ext4"
mv $W/nix root/nix
