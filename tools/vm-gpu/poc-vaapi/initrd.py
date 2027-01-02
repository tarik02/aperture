# initrd.py [ext4|squashfs]: in a folder whose x/ holds the unpacked kernel and busybox packages of one architecture
# of ../guest/packages.txt. Writes initrd, which mounts /dev/vda, of that type, as the root.
import lzma, os, re, sys, subprocess, gzip, stat
from pathlib import Path
base=next(Path('x/usr/lib/modules').iterdir())
deps={}
for line in open(base/'modules.dep') if (base/'modules.dep').exists() else []:
    a,b=line.split(':'); deps[a]=b.split()
mods={re.sub(r'\.ko.*','',p.name).replace('-','_'):p for p in base.rglob('*.ko*')}
def info(p):
    d=lzma.open(p).read() if p.name.endswith('.xz') else p.read_bytes()
    return d, [x for x in re.search(rb'\0depends=([^\0]*)\0',d).group(1).decode().split(',') if x]
order=[]; data={}
def add(n):
    n=n.replace('-','_')
    if n in order or n in done: return
    if n not in mods: print('builtin?',n); done.add(n); return
    d,dep=info(mods[n])
    done.add(n)
    for x in dep: add(x)
    data[n]=d; order.append(n)
done=set()
fs=sys.argv[1] if len(sys.argv)>1 else 'ext4'
for n in 'virtio_pci virtio_blk virtio_net virtio_gpu crc32c_cryptoapi'.split()+[fs]: add(n)
print(order)
out=bytearray(); ino=0
def entry(name,mode,content=b'',rdev=(0,0)):
    global ino; ino+=1
    h='070701'+''.join('%08X'%v for v in (ino,mode,0,0,1,0,len(content),0,0,*rdev,len(name)+1,0))
    out.extend(h.encode()+name.encode()+b'\0'); out.extend(b'\0'*(-len(out)%4)); out.extend(content); out.extend(b'\0'*(-len(out)%4))
for d in 'bin dev proc sys root mods'.split(): entry(d,0o40755)
entry('dev/console',0o20600,rdev=(5,1))
entry('bin/busybox',0o100755,Path('x/usr/bin/busybox').read_bytes())
entry('bin/sh',0o120777,b'busybox')
for i,n in enumerate(order): entry(f'mods/{i:02}-{n}.ko',0o100644,data[n])
entry('init',0o100755,b'''#!/bin/sh
/bin/busybox --install -s /bin
mount -t devtmpfs dev /dev; exec </dev/console >/dev/console 2>&1
mount -t proc proc /proc; mount -t sysfs sys /sys
for m in /mods/*.ko; do insmod $m; done
i=0; while [ ! -b /dev/vda ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
mount -t FS /dev/vda /root || exec sh
mount --move /dev /root/dev; umount /proc /sys
exec switch_root /root /init
'''.replace(b'FS',fs.encode()))
entry('TRAILER!!!',0)
open('initrd','wb').write(gzip.compress(bytes(out)))
