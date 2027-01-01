"""Cross-build the APG1 bridge and assemble a private WINQ Windows host kit."""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

from build_support import ROOT, checksum, copy_files, fetch, run, write_checksums

WINDOWS = ROOT / 'windows'
WINQ4 = ROOT / 'winq4'
ENCODER = (ROOT / 'encode/windows.c', ROOT / 'encode/server.c')
WINQ = 'try-omarchy-windows-1.0.0'
DLL = 'libvirglrenderer-1.dll'
HELPER = 'host-encoder.exe'


def download(group: str, dest: Path) -> None:
    inputs = json.loads((WINDOWS / 'inputs.json').read_text())
    for name, pin in inputs[group].items():
        fetch(pin['url'], pin['sha256'], dest / name)


def build_helper(dest: Path, env: dict[str, str]) -> None:
    encode = dest / 'encode'
    copy_files(encode, *ENCODER)
    run('patch', '--batch', '--forward', '--fuzz=0', '-p1', '-i', WINQ4 / 'helper.patch', cwd=encode)
    if (
        '"APG1"' not in (encode / 'server.c').read_text()
        or 'copy_generation' not in (encode / 'windows.c').read_text()
    ):
        raise ValueError('Missing APG1 encoder changes')
    run(
        'x86_64-w64-mingw32-clang', '-O3', '-Wall', '-Iencode', '-I', WINQ4,
        'encode/windows.c', 'encode/server.c', '-lbcrypt', '-ld3d11', '-ldxgi', '-ldxguid', '-lws2_32',
        '-o', HELPER, cwd=dest, env=env,
    )


def prepare_renderer(dest: Path) -> None:
    run('tar', '--zstd', '-xf', 'epoxy.zst', 'ucrt64', cwd=dest)
    pc = dest / 'ucrt64/lib/pkgconfig/epoxy.pc'
    pc.write_text(pc.read_text().replace('prefix=/ucrt64', 'prefix=${pcfiledir}/../..'))

    src = dest / 'src'
    src.mkdir()
    run('tar', '-xzf', 'renderer.tgz', '--strip-components=1', '-C', src, cwd=dest)
    run(
        'tar', '-xzf', 'winq.tgz', '--strip-components=3',
        f'{WINQ}/runtime-build/patches/virglrenderer', cwd=dest,
    )
    patches = sorted((dest / 'virglrenderer').glob('*.patch'))
    for patch in [*patches, WINQ4 / 'renderer.patch']:
        run('patch', '--batch', '--forward', '-p1', '-i', patch, cwd=src)
    copy_files(src / 'src', WINQ4 / 'producer.c', WINQ4 / 'bridge.h', WINQ4 / 'exports.def')


def build_renderer(dest: Path, env: dict[str, str]) -> None:
    prepare_renderer(dest)
    run(
        'meson', 'setup', '--cross-file', WINQ4 / 'cross', '--buildtype=release',
        '-Dtests=false', '-Dvideo=false', '-Dvenus=false', 'build', 'src', cwd=dest, env=env,
    )
    run('ninja', '-C', 'build', '-j', os.environ.get('JOBS') or '2', f'src/{DLL}', cwd=dest, env=env)
    copy_files(dest, dest / 'build/src' / DLL)
    shutil.copy2(dest / 'src/COPYING', dest / 'virglrenderer-COPYING')


def bridge(dest: Path, *, path: str | None = None) -> None:
    dest.mkdir()
    download('bridge', dest)
    env = {
        'PATH': path or os.environ['PATH'],
        'PKG_CONFIG_LIBDIR': str(dest / 'ucrt64/lib/pkgconfig'),
        'PKG_CONFIG_PATH': '',
    }
    build_helper(dest, env)
    build_renderer(dest, env)
    for name in (DLL, HELPER):
        print(f'{checksum(dest / name)}  {name}')


def toolchain(work: Path) -> str:
    llvm = work / 'llvm'
    llvm.mkdir()
    run('tar', '-xJf', work / 'llvm.tar.xz', '--strip-components=1', '-C', llvm)
    venv = work / 'venv'
    run(sys.executable, '-m', 'venv', venv)
    run(
        venv / 'bin/python', '-m', 'pip', '--isolated', 'install', '--no-cache-dir',
        '--only-binary=:all:', '--require-hashes', '-r', WINQ4 / 'requirements.txt',
    )
    return os.pathsep.join([str(venv / 'bin'), str(llvm / 'bin'), os.environ['PATH']])


def licenses(kit: Path, out: Path, llvm: Path) -> None:
    dest = kit / 'LICENSES/aperture'
    include = out / 'ucrt64/include'
    copy_files(
        dest, ROOT.parents[1] / 'LICENSE', out / 'virglrenderer-COPYING',
        out / 'encode/nvEncodeAPI.h', include / 'EGL/eglplatform.h', include / 'KHR/khrplatform.h',
    )
    with (dest / 'try-omarchy-windows-LICENSE').open('wb') as license_file:
        run('tar', '-xOf', out / 'winq.tgz', f'{WINQ}/LICENSE', stdout=license_file)
    mingw = llvm / 'x86_64-w64-mingw32/share/mingw32'
    copy_files(dest / 'llvm-mingw', llvm / 'LICENSE.TXT', *mingw.glob('COPYING*'))


def provenance(kit: Path) -> None:
    dest = kit / 'provenance/aperture'
    copy_files(dest, WINDOWS / 'SOURCES.txt', ROOT / 'windows_host.py', ROOT / 'build_support.py')
    copy_files(dest / 'windows', WINDOWS / 'inputs.json')
    copy_files(dest / 'encode', *ENCODER)
    sources = (
        'bridge.h', 'consumer.h', 'producer.c', 'helper.patch', 'renderer.patch',
        'exports.def', 'cross', 'requirements.txt',
    )
    copy_files(dest / 'winq4', *(WINQ4 / name for name in sources))
    write_checksums(kit, [kit / 'bin' / DLL, kit / HELPER], dest / 'SHA256SUMS')


def build(dest: Path) -> None:
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        download('host', work)
        out = work / 'build'
        bridge(out, path=toolchain(work))

        kit = work / 'kit'
        run('unzip', '-q', work / 'portable.zip', '-d', kit)
        copy_files(kit / 'bin', out / DLL)
        copy_files(kit, out / HELPER)
        licenses(kit, out, work / 'llvm')
        provenance(kit)
        shutil.copytree(kit, dest)
