from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

from build_support import ROOT, fetch, run

SRC = ROOT / 'macos-qemu'
KEYMAP = 'f5772a62ec52591ff6870b7e8ef32482371f22c6'
LIBRARIES = (
    'nettle', 'gmp', 'dtc', 'glib', 'gettext', 'pcre2', 'pixman', 'libslirp',
    'libepoxy-angle', 'virglrenderer', 'libpng', 'libangle', 'zstd', 'jpeg-turbo',
)


def build_env(work: Path) -> dict[str, str]:
    for directory in ('home', 'tmp', 'cache', 'modules', 'bin', 'pc', 'stubs', 'build'):
        (work / directory).mkdir()
    return {
        'HOME': str(work / 'home'),
        'CFFIXED_USER_HOME': str(work / 'home'),
        'TMPDIR': str(work / 'tmp'),
        'XDG_CACHE_HOME': str(work / 'cache'),
        'CLANG_MODULE_CACHE_PATH': str(work / 'modules'),
        'PIP_NO_INDEX': '1',
        'PIP_DISABLE_PIP_VERSION_CHECK': '1',
        'PIP_CACHE_DIR': str(work / 'cache/pip'),
        'PYTHONNOUSERSITE': '1',
        'PYTHONPATH': '',
        'PATH': f'{work}/bin:{work}/python/bin:/usr/bin:/bin:/usr/sbin:/sbin',
        'PKG_CONFIG_LIBDIR': str(work / 'pc'),
        'PKG_CONFIG_PATH': str(work / 'pc'),
    }


def build_tools(work: Path, env: dict[str, str]) -> None:
    run('tar', 'xf', 'python.tar.gz', cwd=work, env=env)
    run(
        work / 'python/bin/python3', '-m', 'pip', '--isolated', '--disable-pip-version-check',
        'install', '--no-index', '--no-deps', *sorted(work.glob('*-*.whl')), cwd=work, env=env,
    )
    ninja = work / 'bin/ninja'
    with ninja.open('wb') as out:
        run('unzip', '-p', 'ninja.whl', '*/scripts/ninja', cwd=work, env=env, stdout=out)
    ninja.chmod(0o755)

    run('tar', 'xf', 'pkgconf.tar.xz', cwd=work, env=env)
    source = work / 'pkgconf-2.5.1'
    run('./configure', f'--prefix={work}', '--disable-shared', cwd=source, env=env)
    run('make', '-j2', cwd=source, env=env)
    run('make', 'install', cwd=source, env=env)
    (work / 'bin/pkg-config').symlink_to('pkgconf')


def patch_qemu(work: Path, env: dict[str, str]) -> None:
    source = work / 'src'
    source.mkdir()
    run('tar', 'xf', 'qemu.tar.gz', '-C', source, '--strip-components=1', cwd=work, env=env)
    keymap = source / 'subprojects/keycodemapdb'
    if KEYMAP not in keymap.with_suffix('.wrap').read_text():
        raise ValueError('unexpected keycodemapdb revision in QEMU')
    keymap.mkdir()
    run('tar', 'xf', 'keymap.tar.gz', '-C', keymap, '--strip-components=1', cwd=work, env=env)
    run('patch', '-F0', '-p1', '-i', SRC / 'qemu-hvf.patch', cwd=source, env=env)


def prepare_links(work: Path, opt: Path, env: dict[str, str]) -> None:
    # Compile against the bottles but link against the kit's final install names.
    prefix = '@@HOMEBREW_PREFIX@@/opt/'
    for pc in opt.glob('*/lib/pkgconfig/*.pc'):
        text = re.sub(r'@@HOMEBREW_CELLAR@@/([^/]+)/[^/\s]+', rf'{opt}/\1', pc.read_text())
        text = text.replace(prefix, f'{opt}/')
        text = re.sub(r'-L\S*', f'-L{work}/stubs', text)
        (work / 'pc' / pc.name).write_text(text)

    stub = work / 'tmp/lib.tbd'
    for name in LIBRARIES:
        for lib in (opt / name / 'lib').glob('*.dylib'):
            if not lib.is_file():
                continue
            if re.search(r'\.\d.*\.dylib$', lib.name) and not lib.name.endswith('-2.0.dylib'):
                continue
            run('xcrun', 'tapi', 'stubify', '-o', stub, lib.resolve(), cwd=work, env=env)
            text = stub.read_text().replace(
                prefix + 'virglrenderer/lib/libvirglrenderer.1.dylib', '@loader_path/renderer.dylib'
            )
            target = work / 'stubs' / lib.with_suffix('.tbd').name
            target.write_text(text.replace(prefix, '@loader_path/../opt/'))


def build_qemu(work: Path, opt: Path, env: dict[str, str]) -> None:
    libs = ('libangle', 'libepoxy-angle', 'virglrenderer')
    headers = ' '.join(f'-I{opt}/{name}/include' for name in (*libs, 'dtc'))
    rpaths = ' '.join(f'-Wl,-rpath,@loader_path/../opt/{name}/lib' for name in libs)
    build = work / 'build'
    run(
        '../src/configure', f'--prefix={work}/out', f'--python={work}/python/bin/python3',
        '--cc=clang', '--host-cc=clang', '--target-list=aarch64-softmmu', '--enable-hvf',
        '--disable-tcg', '--disable-pvg', '--disable-rust', '--disable-download',
        '--disable-tests', '--disable-docs', '--disable-debug-info', '--disable-werror',
        '--disable-bsd-user', '--disable-guest-agent', '--disable-sdl', '--disable-gtk',
        '--disable-curses', '--disable-nettle', '--disable-libssh', '--disable-gnutls',
        '--disable-libusb', '--disable-vde', '--disable-tools', '--enable-cocoa',
        '--enable-opengl', '--enable-virglrenderer', '--enable-pixman', '--enable-slirp',
        '--enable-fdt=system', '--enable-trace-backends=log,simple', '--enable-malloc=system',
        f'--extra-cflags=-DAPERTURE_HVF_RECLAIM {headers}',
        f'--extra-ldflags=-L{work}/stubs {rpaths}',
        cwd=build, env=env,
    )
    run('ninja', '-j3', 'qemu-system-aarch64-unsigned', cwd=build, env=env)


def build_patched_qemu(opt: Path, binary: Path) -> None:
    work = Path.cwd() / 'reclaim'
    work.mkdir()
    for name, spec in json.loads((SRC / 'reclaim.json').read_text()).items():
        fetch(spec['url'], spec['sha256'], work / name)

    env = build_env(work)
    build_tools(work, env)
    patch_qemu(work, env)
    prepare_links(work, opt, env)
    build_qemu(work, opt, env)
    shutil.copy(work / 'build/qemu-system-aarch64-unsigned', binary)
    entitlements = work / 'src/accel/hvf/entitlements.plist'
    run('codesign', '--force', '-s', '-', '--entitlements', entitlements, binary, env=env)
