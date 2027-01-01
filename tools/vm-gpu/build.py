"""Build a private Aperture VM kit or its versioned release archives."""

from __future__ import annotations

import argparse
import os
import platform
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True

from build_support import ROOT, run, write_checksums
from guest import image, mesa
import windows_host

HOSTS = {('Linux', 'x86_64'): 'windows-amd64', ('Darwin', 'arm64'): 'darwin-arm64'}
GUESTS = {('Linux', 'x86_64'): 'amd64', ('Linux', 'aarch64'): 'arm64'}


def build_host(target: str, dest: Path) -> None:
    if target == 'windows-amd64':
        windows_host.build(dest)
    else:
        with tempfile.TemporaryDirectory() as work:
            run(
                sys.executable, '-B', ROOT / 'macos-qemu/host.py', dest,
                cwd=Path(work), env={'PYTHONPATH': str(ROOT)},
            )


def archive(source: Path, dest: Path) -> None:
    tar = ['tar', '-C', source]
    if sys.platform == 'linux':
        tar.extend(['--sort=name', '--mtime=@1', '--owner=0', '--group=0', '--numeric-owner'])
    with subprocess.Popen([*tar, '-cf', '-', '.'], stdout=subprocess.PIPE) as process:
        run('zstd', '-3', '-T2', '-o', dest, stdin=process.stdout)
        if process.wait():
            raise RuntimeError(f'Cannot archive {source}')
    run('zstd', '-t', dest)


def release(kit: Path, part: str, target: str, output: Path) -> None:
    manifest = (ROOT.parents[1] / 'Cargo.toml').read_text()
    match = re.search(r'^version = "([0-9][a-zA-Z0-9.+-]*)"$', manifest, re.MULTILINE)
    if not match:
        raise ValueError('Missing workspace version in Cargo.toml')
    version = match[1]
    directory = output / f'v{version}'
    directory.mkdir(parents=True, exist_ok=True)
    if part == 'host':
        layers = {'host': kit}
    else:
        layers = {name: kit / name for name in image.LAYERS}
        target = f'linux-{target}'
    for name, source in layers.items():
        archive(source, directory / f'aperture-vm-{name}-{version}-{target}.tar.zst')
    files = sorted(directory.glob('aperture-vm-*.tar.zst'))
    write_checksums(directory, files, directory / 'SHA256SUMS')


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for name, description in [
        ('host', 'Build QEMU and the GPU bridge for the host'),
        ('guest', 'Build the four Linux guest layers from Nix'),
        ('mesa', 'Prepare a reusable Linux graphics layer'),
        ('windows-bridge', 'Cross-compile just the Windows renderer and encoder'),
    ]:
        command = commands.add_parser(name, help=description)
        command.add_argument('output', type=Path)
        if name in ('host', 'guest'):
            command.add_argument('--archive', action='store_true', help='Write versioned tar.zst files')
    manual = commands.add_parser('from-oci', help='Pack a manually extracted session in this directory')
    manual.add_argument('platform', choices=['windows', 'macos'])
    manual.add_argument('--runner', type=Path, help='Override the Linux runner at boot')
    return parser.parse_args()


def main() -> None:
    args = arguments()
    os.environ.update(LC_ALL='C', COPYFILE_DISABLE='1')
    os.umask(0o022)
    if args.command == 'from-oci':
        image.from_oci('amd64' if args.platform == 'windows' else 'arm64', args.runner)
        return

    machine = platform.system(), platform.machine()
    targets = HOSTS if args.command == 'host' else GUESTS
    if machine not in targets:
        raise SystemExit(f'Cannot build {args.command} on {" ".join(machine)}')
    target = targets[machine]
    output = args.output.absolute()
    if args.command == 'windows-bridge':
        windows_host.bridge(output)
        return
    if args.command == 'mesa':
        mesa.build(target, output)
        return

    build = build_host if args.command == 'host' else image.build
    if args.archive:
        with tempfile.TemporaryDirectory() as work:
            kit = Path(work) / 'kit'
            build(target, kit)
            release(kit, args.command, target, output)
    else:
        if output.exists() or output.is_symlink():
            raise SystemExit(f'Output already exists: {output}')
        build(target, output)


if __name__ == '__main__':
    main()
