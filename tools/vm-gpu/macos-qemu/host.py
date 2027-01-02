"""Assemble and verify the Apple Silicon QEMU + VirGL + VideoToolbox host kit."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
from subprocess import check_output
import sys
import tempfile

from angle import build_angle
from build_support import ROOT, copy_files, run
from qemu import (
    MACOS_MIN,
    PATCHES,
    QEMU_PATCHES,
    SLIRP_PATCHES,
    VIRGL_PATCHES,
    build_qemu_stack,
    otool_deps,
)

SRC = ROOT / 'macos-qemu'
SOURCES_FILE = ROOT / 'sources.json'

BRIDGE_SOURCES = ('capture.c', 'encoder.c', 'header.c', 'metal.m', 'rings.c', 'server.c')
BRIDGE_HEADERS = ('encoder.h', 'header.h', 'rings.h', 'server.h')

ENTITLEMENTS_XML = """\
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.hypervisor</key>
  <true/>
</dict>
</plist>
"""


def load_sources() -> dict:
    return json.loads(SOURCES_FILE.read_text())


def load_rpaths(path: Path) -> list[str]:
    out: list[str] = []
    cmd = ''
    for line in check_output(['otool', '-l', path], text=True).splitlines():
        s = line.strip()
        if s.startswith('cmd '):
            cmd = s.split()[1]
        elif cmd == 'LC_RPATH' and s.startswith('path '):
            out.append(s.split()[1])
    return out


def build_bridge(angle_dir: Path, qemu_dir: Path, kit: Path) -> None:
    lib_dir = kit / 'lib'
    out = lib_dir / 'libaperture-bridge.dylib'
    run(
        'xcrun', 'clang', '-O3', '-Wall', '-Wextra', '-fobjc-arc',
        '-DGL_GLEXT_PROTOTYPES', '-dynamiclib', f'-mmacosx-version-min={MACOS_MIN}',
        '-I', ROOT, '-I', qemu_dir / 'include', '-I', angle_dir / 'include',
        *(SRC / name for name in BRIDGE_SOURCES),
        str(lib_dir / 'libvirglrenderer.1.dylib'),
        str(lib_dir / 'libEGL.dylib'),
        str(lib_dir / 'libGLESv2.dylib'),
        '-framework', 'Foundation', '-framework', 'Metal',
        '-framework', 'CoreVideo', '-framework', 'CoreMedia',
        '-framework', 'CoreFoundation', '-framework', 'VideoToolbox',
        '-Wl,-headerpad_max_install_names',
        '-Wl,-install_name,@loader_path/libaperture-bridge.dylib',
        '-o', out,
    )


def relocate_and_sign(kit: Path, work: Path) -> None:
    lib_dir = kit / 'lib'
    qemu_bin = kit / 'bin/qemu-system-aarch64'
    kit_libs = {p.name for p in lib_dir.glob('*.dylib')}

    entitlements = work / 'entitlements.plist'
    entitlements.write_text(ENTITLEMENTS_XML)

    def rewrite(target: Path, rel_prefix: str, extra_rpath: str | None = None) -> None:
        changes: list[str] = []
        if target.suffix == '.dylib':
            changes.extend(['-id', f'@loader_path/{target.name}'])
        for dep in otool_deps(target):
            if dep.startswith(('/System/Library/', '/usr/lib/')):
                continue
            base = Path(dep).name
            if base not in kit_libs:
                raise ValueError(f'{target}: dependency outside kit and system: {dep}')
            wanted = f'{rel_prefix}/{base}'
            if wanted != dep:
                changes.extend(['-change', dep, wanted])
        existing_rpaths = load_rpaths(target)
        for rpath in existing_rpaths:
            if rpath != extra_rpath:
                changes.extend(['-delete_rpath', rpath])
        if extra_rpath and extra_rpath not in existing_rpaths:
            changes.extend(['-add_rpath', extra_rpath])
        if changes:
            run('install_name_tool', *changes, target)

    for dylib in sorted(lib_dir.glob('*.dylib')):
        dylib.chmod(0o755)
        rpath = '@loader_path' if dylib.name in ('libepoxy.0.dylib', 'libEGL.dylib') else None
        rewrite(dylib, '@loader_path', extra_rpath=rpath)
        run('codesign', '-fs', '-', dylib)

    qemu_bin.chmod(0o755)
    rewrite(qemu_bin, '@loader_path/../lib', extra_rpath='@loader_path/../lib')
    run('codesign', '-fs', '-', '--entitlements', entitlements, qemu_bin)


def package_provenance(kit: Path, angle_dir: Path) -> None:
    copy_files(kit / 'LICENSES/angle', angle_dir / 'LICENSE')
    copy_files(kit / 'LICENSES/aperture', ROOT.parents[1] / 'LICENSE')

    prov = kit / 'provenance'
    copy_files(prov, SOURCES_FILE, ROOT / 'build_support.py', ROOT / 'protocol.h')
    copy_files(
        prov / 'macos-qemu',
        SRC / 'angle.py', SRC / 'qemu.py', SRC / 'host.py',
        *(SRC / f for f in (*BRIDGE_SOURCES, *BRIDGE_HEADERS)),
    )
    for project, names in (
        ('qemu', QEMU_PATCHES),
        ('virglrenderer', VIRGL_PATCHES),
        ('libslirp', SLIRP_PATCHES),
    ):
        copy_files(prov / 'patches' / project, *(PATCHES / project / n for n in names))


def verify_kit(kit: Path, work: Path) -> None:
    qemu_bin = kit / 'bin/qemu-system-aarch64'
    lib_dir = kit / 'lib'
    kit_libs = {p.name for p in lib_dir.glob('*.dylib')}
    no_gui = {qemu_bin, lib_dir / 'libaperture-bridge.dylib'}

    for binary in [qemu_bin, *sorted(lib_dir.glob('*.dylib'))]:
        for dep in otool_deps(binary):
            if binary in no_gui and ('Cocoa.framework' in dep or 'AppKit.framework' in dep):
                raise ValueError(f'{binary}: forbidden GUI framework dependency {dep}')
            if dep.startswith(('/System/Library/', '/usr/lib/')):
                continue
            prefix = '@loader_path/../lib/' if binary == qemu_bin else '@loader_path/'
            if not dep.startswith(prefix) or dep.removeprefix(prefix) not in kit_libs:
                raise ValueError(f'{binary}: unexpected external dependency {dep}')
        for rpath in load_rpaths(binary):
            if not rpath.startswith('@loader_path'):
                raise ValueError(f'{binary}: unexpected LC_RPATH {rpath}')
        run('codesign', '--verify', '--strict', binary)

    ent = plistlib.loads(check_output(['codesign', '-d', '--entitlements', '-', '--xml', qemu_bin]))
    if not ent.get('com.apple.security.hypervisor'):
        raise ValueError(f'{qemu_bin}: missing com.apple.security.hypervisor entitlement')

    version_out = check_output([str(qemu_bin), '--version'], text=True, cwd=kit)
    print(version_out.strip())
    machines = check_output([str(qemu_bin), '-machine', 'help'], text=True, cwd=kit)
    if '\nvirt ' not in f'\n{machines}':
        raise ValueError('QEMU missing virt machine')
    displays = check_output([str(qemu_bin), '-display', 'help'], text=True, cwd=kit)
    if 'egl-headless' not in displays or 'cocoa' in displays:
        raise ValueError(f'unexpected QEMU display list:\n{displays}')

    test_bin = work / 'test_header'
    run(
        'xcrun', 'clang', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
        '-I', ROOT, SRC / 'header.c', SRC / 'test_header.c', '-lm', '-o', test_bin,
    )
    run(test_bin)


def assemble_kit(angle_dir: Path, qemu_dir: Path, dest: Path, work: Path) -> None:
    kit = work / 'kit'
    shutil.copytree(qemu_dir / 'bin', kit / 'bin')
    shutil.copytree(qemu_dir / 'lib', kit / 'lib')
    shutil.copytree(qemu_dir / 'share', kit / 'share')
    shutil.copytree(qemu_dir / 'LICENSES', kit / 'LICENSES')
    for lib in ('libEGL.dylib', 'libGLESv2.dylib'):
        shutil.copy2(angle_dir / 'lib' / lib, kit / 'lib' / lib)

    build_bridge(angle_dir, qemu_dir, kit)
    relocate_and_sign(kit, work)
    package_provenance(kit, angle_dir)
    verify_kit(kit, work)
    shutil.copytree(kit, dest, symlinks=True)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', choices=('angle', 'qemu', 'kit'), default='kit')
    parser.add_argument('dest', type=Path)
    return parser.parse_args()


def main() -> None:
    if sys.platform != 'darwin' or platform.machine() != 'arm64':
        raise SystemExit('Build the macOS host on Apple Silicon')
    args = parse_args()
    dest = args.dest.resolve()
    sources = load_sources()
    os.umask(0o022)

    with tempfile.TemporaryDirectory(prefix='aperture-macos-host-') as tmp:
        work = Path(tmp)
        if args.stage == 'angle':
            build_angle(sources, work, dest)
            return

        angle_env = os.getenv('APERTURE_MACOS_ANGLE_DIR')
        if angle_env:
            angle_dir = Path(angle_env).resolve()
        else:
            angle_dir = work / 'angle-out'
            build_angle(sources, work / 'angle-work', angle_dir)

        archive_env = os.getenv('APERTURE_MACOS_SOURCES_DIR')
        archive_dir = Path(archive_env).resolve() if archive_env else None

        if args.stage == 'qemu':
            build_qemu_stack(sources, work, angle_dir, dest, archive_dir)
            return

        if dest.exists() or dest.is_symlink():
            raise FileExistsError(dest)
        qemu_env = os.getenv('APERTURE_MACOS_QEMU_DIR')
        if qemu_env:
            qemu_dir = Path(qemu_env).resolve()
        else:
            qemu_dir = work / 'qemu-out'
            build_qemu_stack(sources, work / 'qemu-work', angle_dir, qemu_dir, archive_dir)

        assemble_kit(angle_dir, qemu_dir, dest, work)


if __name__ == '__main__':
    main()
