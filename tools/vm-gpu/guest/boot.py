from __future__ import annotations

import lzma
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from build_support import ROOT, fetch, run

GUEST = ROOT / 'guest'
COMMON_MODULES = ['virtio_blk', 'virtio_net', 'virtio_gpu', 'squashfs', 'overlay', 'tun']
MODULES = {
    'amd64': [*COMMON_MODULES, 'zram'],
    'arm64': ['virtio_pci', *COMMON_MODULES, 'of_pmem', 'nd_pmem', 'virtio_balloon', 'zram'],
}


def unpack_debian(arch: str, packages: Path, dest: Path) -> None:
    pins = (GUEST / 'packages.txt').read_text().splitlines(keepends=True)
    selected = [line for line in pins if line.rstrip().endswith(f'_{arch}.deb')]
    (dest / 'guest-packages.txt').write_text(''.join(selected))
    for line in selected:
        digest, snapshot, name = line.split()
        archive = packages.parent / name
        fetch(f'https://snapshot.debian.org/file/{snapshot}', digest, archive)
        run('dpkg-deb', '-x', archive, packages)

    notices = dest / 'debian-notices'
    shutil.copytree(packages / 'usr/share/doc', notices, symlinks=True)
    for link in notices.rglob('*'):
        if link.is_symlink():
            link.unlink()


def install_modules(arch: str, packages: Path, kernel: str, dest: Path) -> None:
    if not (packages / 'lib').is_symlink():
        (packages / 'lib').symlink_to('usr/lib')
    run('depmod', '-b', packages, kernel)
    # init loads these by filename, so keep modprobe's dependency order.
    modules: dict[Path, None] = {}
    for name in MODULES[arch]:
        dependencies = subprocess.check_output(
            ['modprobe', '-d', packages, '-S', kernel, '--show-depends', name], text=True
        )
        for line in dependencies.splitlines():
            if line.startswith('insmod '):
                modules[Path(line.split()[1])] = None
    for number, module in enumerate(modules, 1):
        with lzma.open(module) as source, (dest / f'{number:02}.ko').open('wb') as output:
            shutil.copyfileobj(source, output)


def pack_initrd(root: Path, dest: Path) -> None:
    entries = [root, *sorted(root.rglob('*'))]
    for path in entries:
        os.utime(path, (0, 0), follow_symlinks=False)
    names = [str(path.relative_to(root)) for path in entries]
    with tempfile.TemporaryFile() as archive, dest.open('wb') as output:
        subprocess.run(
            ['cpio', '-o', '-H', 'newc', '--owner=0:0', '--reproducible'],
            cwd=root, input='\n'.join(names) + '\n', text=True, stdout=archive, check=True,
        )
        archive.seek(0)
        run('gzip', '-n', '-9', stdin=archive, stdout=output)


def build(arch: str, packages: Path, dest: Path, runner: Path | None = None) -> None:
    kernel, = (packages / 'usr/lib/modules').iterdir()
    image = packages / f'boot/vmlinuz-{kernel.name}' if arch == 'amd64' else kernel / 'vmlinuz'
    shutil.copyfile(image, dest / 'kernel')
    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        root.chmod(0o755)
        for name in ('bin', 'dev', 'sys', 'proc', 'mods', 'rw', 'guest', 'graphics', 'session', 'runner'):
            (root / name).mkdir()
        run('install', '-m755', packages / 'usr/bin/busybox', root / 'bin/busybox')
        (root / 'bin/sh').symlink_to('busybox')
        run('install', '-m755', GUEST / 'init', root / 'init')
        run('install', '-m644', GUEST / 'pool', GUEST / 'tenant', GUEST / 'demo.html', root)
        if runner:
            run('install', '-m755', runner, root / 'new-runner')
        install_modules(arch, packages, kernel.name, root / 'mods')
        pack_initrd(root, dest / 'initrd')
