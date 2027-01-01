from __future__ import annotations

import os
import tempfile
from pathlib import Path

from build_support import ROOT, run, write_checksums
from guest import boot, copy_store, mesa, squash, store_paths

LAYERS = ('boot', 'session', 'mesa', 'runner')


def nix_build(name: str, work: Path) -> Path:
    link = work / name
    run('nix', 'build', f'{ROOT.parents[1]}#aperture-vm-{name}', '--out-link', link, '--print-build-logs')
    return link.resolve(strict=True)


def check_runner(binary: Path) -> None:
    run('grep', '-aq', 'APERTURE_BRIDGE_KEY', binary)


def build_session(arch: str, graphics: Path, work: Path, dest: Path) -> None:
    session = nix_build('session', work)
    runner = nix_build('runner', work)
    check_runner(runner / 'libexec/aperture-runner')

    root = work / 'root'
    for name in ('bin', 'data', 'tmp', 'run', 'nix/store'):
        (root / name).mkdir(parents=True)
    run('cp', '-a', session / 'etc', root)
    run('cp', '-a', session / 'bin/chromium', root / 'bin')
    (root / 'run/opengl-driver').symlink_to(mesa.DRIVERS[arch])

    # Keep the runtime dependencies on the stable session disk, not the runner overlay.
    shared = set(map(Path, (graphics / 'complete-paths').read_text().splitlines()))
    if not shared:
        raise ValueError('Empty Mesa closure manifest')
    for path in store_paths('nix', 'path-info', '-r', session, runner):
        if path not in shared and path not in (session, runner):
            copy_store(root / 'nix/store', path)
    squash(root, dest / 'session/session.sqfs')

    overlay = work / 'overlay'
    (overlay / 'bin').mkdir(parents=True)
    (overlay / 'bin/aperture-runner').symlink_to(runner / 'bin/aperture-runner')
    copy_store(overlay / 'nix/store', runner)
    squash(overlay, dest / 'runner/runner.sqfs')


def build(arch: str, dest: Path) -> None:
    dest.mkdir()
    for layer in LAYERS:
        (dest / layer).mkdir()
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        cache = os.getenv('APERTURE_VM_MESA_DIR')
        graphics = Path(cache).resolve() if cache else work / 'graphics'
        if not cache:
            mesa.build(arch, graphics)
        disk = dest / 'mesa/mesa.sqfs'
        run('cp', '--reflink=auto', graphics / 'mesa.sqfs', disk)
        mesa.verify(arch, disk)
        build_session(arch, graphics, work, dest)
        packages = work / 'packages'
        boot.unpack_debian(arch, packages, dest / 'boot')
        boot.build(arch, packages, dest / 'boot')


def from_oci(arch: str, runner: Path | None) -> None:
    root = Path.cwd()
    session = root / 'root'
    if not (session / 'bin/aperture-runner').is_symlink():
        raise ValueError('Expected an unpacked OCI session in root/')
    if runner is None:
        runner_binary, = session.glob('nix/store/*-aperture-unwrapped-*/bin/aperture-runner')
    else:
        runner_binary = runner
    check_runner(runner_binary)
    packages = root / 'packages'
    graphics = root / 'graphics'
    boot.build(arch, packages, root, runner)
    mesa.from_oci(arch, graphics, session, root)
    squash(session.resolve(), root / 'session.sqfs')
    files = [root / name for name in ('kernel', 'initrd', 'session.sqfs', 'mesa.sqfs')]
    write_checksums(root, files, root / 'guest.sha256')
