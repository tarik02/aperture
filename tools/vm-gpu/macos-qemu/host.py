from __future__ import annotations

import json
import os
import platform
import plistlib
import shutil
import sys
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from subprocess import check_output

from build_support import ROOT, copy_files, fetch, run

SRC = ROOT / 'macos-qemu'
KIT = Path('stage')
OPT = Path('opt')
QEMU = OPT / 'qemu-virgl/bin/qemu-system-aarch64'
WORKER = OPT / 'virglrenderer/libexec/virgl_render_server'
RENDERER = OPT / 'virglrenderer/lib/libvirglrenderer.1.dylib'
EPOXY = OPT / 'libepoxy-angle/lib/libepoxy.0.dylib'
DRIVER = OPT / 'kosmickrisp/lib/libvulkan_kosmickrisp.dylib'
DXMT = OPT / 'virglrenderer/libexec/dxmt/lib/libdxmt-native.dylib'
BRIDGE = Path('bridge')
GPU_QEMU = BRIDGE / QEMU.name
GPU_RENDERER = BRIDGE / 'renderer.dylib'
SOURCES = ['angle.c', 'capture.c', 'encoder.c', 'listen.c', 'metal.m', 'rings.c', 'server.c', 'sps.c', 'window.m']


def install_bottle(item: tuple[str, dict[str, str]]) -> None:
    name, spec = item
    archive = Path(f'{name}.tgz')
    url = spec['url']
    headers = ['Authorization: Bearer QQ=='] if url.startswith('https://ghcr.io/') else []
    fetch(url, spec['sha256'], archive, headers=headers)
    dest = OPT / name
    dest.mkdir()
    run('tar', 'xf', archive, '-C', dest, '--strip-components', '2')


def build_bridge(reclaim: bool) -> None:
    BRIDGE.mkdir()
    run(
        'xcrun', 'clang', '-O3', '-Wall', '-fobjc-arc', '-DGL_GLEXT_PROTOTYPES', '-dynamiclib',
        '-I', ROOT, '-I../opt/libepoxy-angle/include', '-I../opt/libangle/include',
        *(SRC / source for source in SOURCES),
        '-L../opt/libangle/lib', '-lEGL', '-lGLESv2',
        '-framework', 'Cocoa', '-framework', 'Metal', '-framework', 'CoreVideo',
        '-framework', 'CoreMedia', '-framework', 'CoreFoundation', '-framework', 'VideoToolbox',
        f'-Wl,-reexport_library,../{EPOXY}', '-Wl,-headerpad_max_install_names',
        '-o', 'bridge.dylib', cwd=BRIDGE,
    )
    shutil.copyfile(RENDERER, GPU_RENDERER)
    if reclaim:
        from reclaim import build_patched_qemu

        build_patched_qemu(OPT.resolve(), GPU_QEMU)
        (KIT / 'hvf-reclaim-v1').touch()
    else:
        shutil.copyfile(QEMU, GPU_QEMU)


def dependency(path: Path, name: str) -> Path | None:
    if name.startswith('@@HOMEBREW_PREFIX@@/opt/'):
        target = Path(name.split('/', 1)[1])
    elif name.startswith('@@HOMEBREW_CELLAR@@/'):
        _, formula, _, rest = name.split('/', 3)
        target = OPT / formula / rest
    elif name.startswith('@loader_path/'):
        target = path.parent / name.split('/', 1)[1]
    elif name.startswith(('/System/Library/', '/usr/lib/', '@executable_path/')):
        return None
    else:
        raise ValueError(f'{path}: unexpected dependency {name}')

    if path == GPU_QEMU and target == RENDERER:
        return GPU_RENDERER
    if path == GPU_RENDERER and target == EPOXY:
        return BRIDGE / 'bridge.dylib'
    return target


def load_commands(path: Path) -> Iterator[tuple[str, str]]:
    cmd = ''
    for line in check_output(['otool', '-l', path], text=True).splitlines():
        line = line.strip()
        if line.startswith('cmd '):
            cmd = line.split()[1]
        elif line.startswith(('name ', 'path ')) and (cmd.endswith('_DYLIB') or cmd == 'LC_RPATH'):
            yield cmd, line.split()[1]


def patch_virgl(dest: Path) -> None:
    # VirGL embeds these as C strings, not Mach-O load commands. The CLI sets cwd to the kit.
    data = dest.read_bytes()
    for old, new in [
        (b'/opt/homebrew/Cellar/virglrenderer/main/libexec/virgl_render_server', b'./render_server'),
        (b'/opt/homebrew/' + bytes(DXMT), b'./' + bytes(DXMT)),
    ]:
        if data.count(old) != 1 or len(new) > len(old):
            raise ValueError(f'{dest}: unexpected VirGL path {old}')
        data = data.replace(old, new.ljust(len(old), b'\0'))
    dest.write_bytes(data)


def sign(dest: Path) -> None:
    keep = ['--preserve-metadata=entitlements'] if dest.name == QEMU.name else []
    run('codesign', '-fs', '-', *keep, dest)
    run('codesign', '--verify', dest)
    if dest.name == QEMU.name:
        entitlements = check_output(['codesign', '-d', '--entitlements', '-', '--xml', dest])
        if not plistlib.loads(entitlements).get('com.apple.security.hypervisor'):
            raise ValueError(f'{dest}: missing hypervisor entitlement')


def relocate(path: Path) -> list[Path]:
    dest = KIT / path
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(path, dest)
    dest.chmod(0o755)
    changes: list[str] = []
    dependencies: list[Path] = []
    for cmd, name in load_commands(path):
        if cmd == 'LC_ID_DYLIB':
            changes.extend(['-id', '@loader_path/' + path.name])
            continue
        target = dependency(path, name)
        if target is None:
            continue
        if cmd != 'LC_RPATH':
            dependencies.append(target)
        relative = '@loader_path/' + os.path.relpath(target, path.parent)
        if relative != name:
            changes.extend(['-rpath' if cmd == 'LC_RPATH' else '-change', name, relative])
    if changes:
        run('install_name_tool', *changes, dest)
    if path in (WORKER, RENDERER, GPU_RENDERER):
        patch_virgl(dest)
    sign(dest)
    return dependencies


def package_binaries() -> None:
    pending = [
        QEMU, GPU_QEMU, WORKER, DXMT, DRIVER,
        OPT / 'vulkan-loader/lib/libvulkan.1.dylib', *OPT.glob('libangle/lib/*.dylib'),
    ]
    seen: set[Path] = set()
    while pending:
        path = pending.pop().resolve(strict=True).relative_to(Path.cwd())
        if path not in seen:
            seen.add(path)
            pending.extend(relocate(path))

    for link in OPT.glob('*/lib/*.dylib'):
        if link.is_symlink() and link.resolve().relative_to(Path.cwd()) in seen:
            (KIT / link).symlink_to(os.path.relpath(link.resolve(), link.parent))
    (KIT / 'render_server').symlink_to(WORKER)
    manifest, = OPT.glob('kosmickrisp/share/vulkan/icd.d/*.json')
    icd = json.loads(manifest.read_text())
    icd['ICD']['library_path'] = './' + str(DRIVER)
    (KIT / 'kosmic.json').write_text(json.dumps(icd))

    # Direct Linux boot needs no UEFI flash images or descriptors.
    share = OPT / 'qemu-virgl/share/qemu'
    shutil.copytree(share, KIT / share, ignore=shutil.ignore_patterns('*.fd', 'firmware'))


def package_sources(reclaim: bool) -> None:
    for folder in OPT.iterdir():
        copy_files(KIT / folder, *(file for file in folder.iterdir() if file.is_file()))
    for folder in ['jpeg-turbo/share/doc', 'lzo/share/doc']:
        shutil.copytree(OPT / folder, KIT / OPT / folder)

    copy_files(KIT / 'LICENSES/aperture', ROOT.parents[1] / 'LICENSE')
    provenance = KIT / 'provenance/aperture'
    sources = ['bottles.json', 'host.py', *SOURCES, 'encoder.h', 'rings.h', 'server.h', 'sps.h']
    if reclaim:
        sources.extend(['qemu-hvf.patch', 'reclaim.py', 'reclaim.json'])
    copy_files(provenance, ROOT / 'build_support.py', ROOT / 'protocol.h', *(SRC / name for name in sources))
    (provenance / 'SOURCES.txt').write_text(
        'Private build only. This is not a complete corresponding-source distribution.\n'
        'See opt/*/{INSTALL_RECEIPT.json,sbom.spdx.json} for upstream versions and sources,\n'
        'including source.scm_revision and source.tap_git_head for the milesbuckton tap.\n'
        'Aperture relocates, patches and signs the binaries and builds a private GL adapter.\n'
        'See host.py for the changes; bottles.json pins the upstream archives.\n'
    )


def verify_qemu() -> None:
    kit = KIT.resolve()
    env = {
        'DYLD_LIBRARY_PATH': str(kit / 'opt/vulkan-loader/lib'),
        'VK_DRIVER_FILES': str(kit / 'kosmic.json'),
        'VK_ICD_FILENAMES': str(kit / 'kosmic.json'),
    }
    for binary in (GPU_QEMU, QEMU):
        run(kit / binary, '--version', cwd=kit, env=env)


def package(dest: Path) -> None:
    if sys.platform != 'darwin' or platform.machine() != 'arm64':
        raise SystemExit('Build the macOS host on Apple Silicon')
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(dest)
    os.umask(0o077)
    major = int(check_output(['sw_vers', '-productVersion'], text=True).split('.')[0])
    if major >= 27:
        os.environ['MACOSX_DEPLOYMENT_TARGET'] = '27.0'

    KIT.mkdir()
    OPT.mkdir()
    bottles = json.loads((SRC / 'bottles.json').read_text())
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(install_bottle, bottles.items()))

    reclaim = os.getenv('APERTURE_BUILD_HVF_RECLAIM') == '1'
    build_bridge(reclaim)
    package_binaries()
    package_sources(reclaim)
    if major >= 27:
        verify_qemu()
    else:
        print('Skipping QEMU --version: runtime needs macOS 27 or later.', file=sys.stderr)
    shutil.copytree(KIT, dest, symlinks=True)


if __name__ == '__main__':
    package(Path(sys.argv[1]))
