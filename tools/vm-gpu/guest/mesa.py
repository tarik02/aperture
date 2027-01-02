from __future__ import annotations

import re
import subprocess
import tempfile
from pathlib import Path

from build_support import run
from guest import copy_store, squash, store_paths

DRIVERS = {
    'amd64': Path('/nix/store/1q1p6fz6s8988rgymvxx5m4hsimwz4hc-mesa-26.3.3'),
    'arm64': Path('/nix/store/wdx1npjfcx030xp7qn67xw4v92s40k18-mesa-26.2.5'),
}


def copy_drivers(source: Path, dest: Path) -> None:
    libraries = ('libEGL_mesa.so*', 'libGLX_mesa.so*', 'libgallium-*.so', 'libvulkan_virtio.so')
    for pattern in (*libraries, 'dri', 'gbm'):
        copy_store(dest / 'lib', *(source / 'lib').glob(pattern))
    copy_store(dest / 'share', source / 'share/glvnd', source / 'share/drirc.d')
    icd = Path('share/vulkan/icd.d')
    copy_store(dest / icd, *(source / icd).glob('virtio_icd.*.json'))


def build(arch: str, dest: Path) -> None:
    dest.mkdir()
    driver = DRIVERS[arch]
    with tempfile.TemporaryDirectory() as work:
        cache = Path(work) / 'cache'
        store = f'local?root={cache}'
        run('nix', 'copy', '--from', 'https://cache.nixos.org', '--to', store, driver)
        disk = Path(work) / 'disk'
        copy_drivers(cache / driver.relative_to('/'), disk / driver.relative_to('/'))

        # Only the omitted Mesa control scripts need Python.
        refs = store_paths('nix-store', '--store', store, '-q', '--references', driver)
        runtime = [p for p in refs if p != driver and '-python3-' not in p.name]
        complete = []
        for path in store_paths('nix', 'path-info', '--store', store, '-r', *runtime):
            source = cache / path.relative_to('/')
            if path.match('*-llvm-*-lib'):
                copy_store(disk / path.relative_to('/') / 'lib', *(source / 'lib').glob('libLLVM*.so*'))
            else:
                copy_store(disk / 'nix/store', source)
                complete.append(str(path))
        (dest / 'complete-paths').write_text('\n'.join(complete) + '\n')
        squash(disk, dest / 'mesa.sqfs')


def verify(arch: str, disk: Path) -> None:
    driver = DRIVERS[arch].relative_to('/') / 'lib'
    required = 'dri/virtio_gpu_dri.so' if arch == 'amd64' else 'libvulkan_virtio.so'
    run('unsquashfs', '-cat', disk, driver / required, stdout=subprocess.DEVNULL)


def from_oci(arch: str, graphics: Path, session: Path, dest: Path) -> None:
    driver, = (graphics / 'nix/store').glob('*-mesa-26.*')
    required = 'virtio_gpu_dri.so' if arch == 'amd64' else 'libvulkan_virtio.so'
    if not list((driver / 'lib').rglob(required)):
        raise ValueError(f'Missing guest Mesa driver: {required}')
    with tempfile.TemporaryDirectory() as work:
        disk = Path(work) / 'mesa'
        for path in (graphics / 'nix/store').iterdir():
            if not re.match(r'[a-z0-9]{32}-', path.name) or path.suffix == '.lock':
                continue
            if (session / 'nix/store' / path.name).exists():
                continue
            copy_store(disk / 'nix/store', path)
        mesa = disk / 'nix/store' / driver.name
        for folder, pattern, keep in [
            ('lib', 'libvulkan_*.so', 'libvulkan_virtio.so'),
            ('share/vulkan/icd.d', '*.json', 'virtio_icd.*'),
        ]:
            directory = mesa / folder
            if directory.is_dir():
                directory.chmod(0o755)
                for file in directory.glob(pattern):
                    if not file.match(keep):
                        file.unlink()
        squash(disk, dest / 'mesa.sqfs')
