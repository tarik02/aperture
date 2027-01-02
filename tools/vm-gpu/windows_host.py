"""Cross-build QEMU, libslirp, virglrenderer, the graphics bridge, and encoder for Windows x64."""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

from build_support import ROOT, checksum, copy_files, fetch, run, write_checksums
from windows.check_kit import check_imports, is_windows_system_dll, pe_imports

WINDOWS = ROOT / 'windows'
WINQ4 = ROOT / 'winq4'
ENCODER = ROOT / 'encode'
PATCHES = ROOT / 'patches'
PROTOCOL = ROOT / 'protocol.h'
BRIDGE = ('producer.c', 'producer.h', 'bridge.h', 'exports.def')
DLL = 'libvirglrenderer-1.dll'
HELPER = 'host-encoder.exe'
FIRMWARE = (
    'qboot.rom',
    'linuxboot_dma.bin',
    'bios-256k.bin',
    'vgabios-virtio.bin',
    'kvmvapic.bin',
    'efi-virtio.rom',
)
ZLIB_SOURCES = (
    'adler32.c', 'compress.c', 'crc32.c', 'deflate.c', 'gzclose.c', 'gzlib.c',
    'gzread.c', 'gzwrite.c', 'infback.c', 'inffast.c', 'inflate.c', 'inftrees.c',
    'trees.c', 'uncompr.c', 'zutil.c',
)


def jobs() -> str:
    return os.environ.get('JOBS') or str(os.cpu_count() or 2)


def load_pins() -> tuple[dict, dict]:
    sources = json.loads((ROOT / 'sources.json').read_text())
    inputs = json.loads((WINDOWS / 'inputs.json').read_text())
    return sources, inputs


def fetch_cached(
    url: str, sha256: str, dest: Path, cache: Path | None = None, *, alt_sha256: str | None = None,
) -> Path:
    allowed = {sha256, *([alt_sha256] if alt_sha256 else [])}
    if cache is not None:
        cached = cache / f'{sha256}-{dest.name}'
        if cached.is_file() and checksum(cached) in allowed:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(cached, dest)
            return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    run('curl', '-fsSL', '--retry', '3', '-o', dest, url)
    got = checksum(dest)
    if got not in allowed:
        raise ValueError(f'{dest.name}: SHA-256 mismatch (got {got})')
    if cache is not None:
        cache.mkdir(parents=True, exist_ok=True)
        shutil.copy2(dest, cache / f'{sha256}-{dest.name}')
    return dest


def extract(archive: Path, dest: Path) -> Path:
    dest.mkdir(parents=True, exist_ok=True)
    run('tar', '-xf', archive, '--strip-components=1', '-C', dest)
    return dest


def apply_patches(src: Path, directory: Path) -> list[Path]:
    applied = sorted(directory.glob('*.patch'))
    for patch in applied:
        run('patch', '--batch', '--forward', '-p1', '-i', patch, cwd=src)
    return applied


def prepare_toolchain(dest: Path) -> tuple[Path, Path]:
    _, inputs = load_pins()
    llvm = dest / 'llvm'
    venv = dest / 'venv'
    if not (llvm / 'bin/x86_64-w64-mingw32-clang').is_file():
        pin = inputs['toolchain']['llvm.tar.xz']
        archive = fetch_cached(pin['url'], pin['sha256'], dest / 'llvm.tar.xz')
        extract(archive, llvm)
        archive.unlink(missing_ok=True)
    if not (venv / 'bin/meson').is_file():
        run(sys.executable, '-m', 'venv', venv)
        run(
            venv / 'bin/python', '-m', 'pip', '--isolated', 'install', '--no-cache-dir',
            '--only-binary=:all:', '--require-hashes', '-r', WINQ4 / 'requirements.txt',
        )
    return llvm, venv


def build_env(llvm: Path, venv: Path, sysroot: Path) -> dict[str, str]:
    path = os.pathsep.join([str(venv / 'bin'), str(llvm / 'bin'), os.environ['PATH']])
    return {
        'PATH': path,
        'PKG_CONFIG': 'pkgconf',
        'PKG_CONFIG_LIBDIR': str(sysroot / 'lib/pkgconfig'),
        'PKG_CONFIG_PATH': '',
        'LC_ALL': 'C',
    }


def write_cross_file(path: Path, sysroot: Path, extra_c_args: list[str] | None = None) -> Path:
    c_args = [f'-I{sysroot}/include', *(extra_c_args or [])]
    link_args = [f'-L{sysroot}/lib']
    path.write_text(
        "[binaries]\n"
        "c = 'x86_64-w64-mingw32-clang'\n"
        "cpp = 'x86_64-w64-mingw32-clang++'\n"
        "ar = 'x86_64-w64-mingw32-ar'\n"
        "strip = 'x86_64-w64-mingw32-strip'\n"
        "ranlib = 'x86_64-w64-mingw32-ranlib'\n"
        "pkg-config = 'pkgconf'\n"
        "windres = 'x86_64-w64-mingw32-windres'\n"
        "\n"
        "[built-in options]\n"
        f"c_args = {c_args!r}\n"
        f"c_link_args = {link_args!r}\n"
        f"cpp_args = {c_args!r}\n"
        f"cpp_link_args = {link_args!r}\n"
        "\n"
        "[properties]\n"
        f"pkg_config_libdir = '{sysroot}/lib/pkgconfig'\n"
        "needs_exe_wrapper = true\n"
        "\n"
        "[host_machine]\n"
        "system = 'windows'\n"
        "cpu_family = 'x86_64'\n"
        "cpu = 'x86_64'\n"
        "endian = 'little'\n"
    )
    return path


def make_pc_relocatable(sysroot: Path) -> None:
    root_str = str(sysroot)
    pc_dir = sysroot / 'lib/pkgconfig'
    if not pc_dir.is_dir():
        return
    for pc in pc_dir.glob('*.pc'):
        text = pc.read_text()
        text = text.replace(f'prefix={root_str}', 'prefix=${pcfiledir}/../..')
        text = text.replace(root_str, '${prefix}')
        pc.write_text(text)


def build_win_iconv(src: Path, sysroot: Path, env: dict[str, str]) -> None:
    run('x86_64-w64-mingw32-clang', '-O2', '-c', 'win_iconv.c', '-o', 'win_iconv.o', cwd=src, env=env)
    run('x86_64-w64-mingw32-ar', 'rcs', sysroot / 'lib/libiconv.a', 'win_iconv.o', cwd=src, env=env)
    copy_files(sysroot / 'include', src / 'iconv.h')


def build_zlib(src: Path, sysroot: Path, env: dict[str, str]) -> None:
    objs: list[str] = []
    for name in ZLIB_SOURCES:
        obj = name.replace('.c', '.o')
        run('x86_64-w64-mingw32-clang', '-O2', '-c', name, '-o', obj, cwd=src, env=env)
        objs.append(obj)
    (sysroot / 'lib/pkgconfig').mkdir(parents=True, exist_ok=True)
    (sysroot / 'include').mkdir(parents=True, exist_ok=True)
    run('x86_64-w64-mingw32-ar', 'rcs', sysroot / 'lib/libz.a', *objs, cwd=src, env=env)
    copy_files(sysroot / 'include', src / 'zlib.h', src / 'zconf.h')
    (sysroot / 'lib/pkgconfig/zlib.pc').write_text(
        f'prefix={sysroot}\n'
        'libdir=${prefix}/lib\n'
        'includedir=${prefix}/include\n'
        'Name: zlib\n'
        'Description: zlib compression library\n'
        'Version: 1.3.1\n'
        'Libs: -L${libdir} -lz\n'
        'Cflags: -I${includedir}\n'
    )


def build_autotools_static(
    src: Path, sysroot: Path, env: dict[str, str], extra_args: list[str],
    pc_name: str, static_define: str | None = None,
) -> None:
    cfg_env = {
        **env,
        'CC': 'x86_64-w64-mingw32-clang',
        'AR': 'x86_64-w64-mingw32-ar',
        'RANLIB': 'x86_64-w64-mingw32-ranlib',
        'STRIP': 'x86_64-w64-mingw32-strip',
        'CFLAGS': f'-O2 -I{sysroot}/include',
        'LDFLAGS': f'-L{sysroot}/lib',
    }
    build_dir = src / '_build'
    build_dir.mkdir()
    run(
        src / 'configure',
        '--host=x86_64-w64-mingw32',
        f'--prefix={sysroot}',
        f'--libdir={sysroot}/lib',
        '--disable-shared',
        '--enable-static',
        *extra_args,
        cwd=build_dir,
        env=cfg_env,
    )
    run('make', f'-j{jobs()}', cwd=build_dir, env=cfg_env)
    run('make', 'install', cwd=build_dir, env=cfg_env)
    if static_define:
        pc = sysroot / 'lib/pkgconfig' / pc_name
        text = pc.read_text()
        if static_define not in text:
            text = text.replace('Cflags:', f'Cflags: {static_define}')
            pc.write_text(text)


def meson_install(
    src: Path, cross: Path, sysroot: Path, env: dict[str, str], options: list[str],
) -> None:
    build_dir = src / '_build'
    run(
        'meson', 'setup', build_dir, src,
        '--cross-file', cross,
        f'--prefix={sysroot}',
        '--libdir=lib',
        '--buildtype=release',
        *options,
        env=env,
    )
    run('ninja', '-C', build_dir, '-j', jobs(), 'install', env=env)


def patch_virgl_meson(src: Path, *, with_bridge: bool) -> None:
    meson = src / 'src/meson.build'
    text = meson.read_text()
    target = "   virglrenderer_sources,\n"
    if target not in text:
        raise RuntimeError('Unexpected virglrenderer src/meson.build layout')
    extra = "   vs_module_defs : 'exports.def',\n"
    if with_bridge:
        extra = (
            "   'producer.c',\n"
            + extra
            + "   link_args : ['-lbcrypt', '-ldxguid', '-ld3d11', '-ldxgi', '-lopengl32'],\n"
        )
    meson.write_text(text.replace(target, target + extra, 1))


def build_virglrenderer(
    archive: Path, work: Path, sysroot: Path, env: dict[str, str], *, with_bridge: bool,
) -> Path:
    src = extract(archive, work / ('virgl-bridge' if with_bridge else 'virgl-base'))
    apply_patches(src, PATCHES / 'virglrenderer')
    copy_files(src / 'src', WINQ4 / 'exports.def')
    if with_bridge:
        copy_files(src / 'src', PROTOCOL, *(WINQ4 / name for name in BRIDGE))
    patch_virgl_meson(src, with_bridge=with_bridge)
    cross = write_cross_file(
        work / ('cross-virgl-bridge.ini' if with_bridge else 'cross-virgl-base.ini'),
        sysroot,
        extra_c_args=['-Wno-error', '-Wno-error=pedantic', '-Wno-error=format', '-Wno-error=incompatible-pointer-types'],
    )
    options = ['-Dtests=false', '-Dvideo=false', '-Dvenus=false']
    if with_bridge:
        build_dir = src / '_build'
        run('meson', 'setup', build_dir, src, '--cross-file', cross, '--buildtype=release', *options, env=env)
        run('ninja', '-C', build_dir, '-j', jobs(), f'src/{DLL}', env=env)
        out = build_dir / 'src' / DLL
        run('x86_64-w64-mingw32-strip', '--strip-debug', out, env=env)
        return out
    meson_install(src, cross, sysroot, env, options)
    return sysroot / 'bin' / DLL


def build_helper(dest: Path, headers: Path, env: dict[str, str]) -> Path:
    sources = sorted(p for p in ENCODER.glob('*.c') if not p.name.startswith('test_'))
    out = dest / HELPER
    run(
        'x86_64-w64-mingw32-clang', '-O3', '-Wall', '-Wno-missing-braces',
        '-I', headers, '-I', ROOT, '-I', WINQ4, '-I', ENCODER,
        *sources,
        '-lbcrypt', '-ld3d11', '-ldxgi', '-ldxguid', '-lws2_32', '-lwinmm',
        '-lmfplat', '-lmfuuid', '-lstrmiids', '-lole32',
        '-o', out, env=env,
    )
    run('x86_64-w64-mingw32-strip', '--strip-unneeded', out, env=env)
    return out


def collect_dlls(roots: list[Path], search_dirs: list[Path], dest_bin: Path, env: dict[str, str]) -> None:
    seen: set[str] = {p.name.lower() for p in dest_bin.glob('*.dll')}
    queue = list(roots)
    while queue:
        current = queue.pop(0)
        for dll in pe_imports(current):
            low = dll.lower()
            if low in seen or is_windows_system_dll(low):
                continue
            found = None
            for folder in search_dirs:
                for candidate in folder.glob('*.dll'):
                    if candidate.name.lower() == low:
                        found = candidate
                        break
                if found:
                    break
            if not found:
                raise RuntimeError(f'{current.name} imports missing DLL: {dll}')
            target = dest_bin / found.name
            shutil.copy2(found, target)
            run('x86_64-w64-mingw32-strip', '--strip-unneeded', target, env=env)
            seen.add(low)
            queue.append(target)


def copy_license_files(dest: Path, src: Path, *names: str) -> None:
    for name in names:
        candidate = src / name
        if candidate.is_file():
            copy_files(dest, candidate)


def build_base(base_dir: Path, toolchain_dir: Path) -> None:
    """Build QEMU + all runtime dependencies into a cacheable base directory."""
    sources, inputs = load_pins()
    dl_cache = base_dir / 'downloads'
    llvm, venv = prepare_toolchain(toolchain_dir)

    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        sysroot = base_dir / 'sysroot'
        kit = base_dir / 'kit'
        if sysroot.exists():
            shutil.rmtree(sysroot)
        if kit.exists():
            shutil.rmtree(kit)
        (sysroot / 'include').mkdir(parents=True)
        (sysroot / 'lib/pkgconfig').mkdir(parents=True)
        (kit / 'bin/share').mkdir(parents=True)
        lic = kit / 'LICENSES'
        env = build_env(llvm, venv, sysroot)
        cross = write_cross_file(work / 'cross.ini', sysroot)

        # gitlab.freedesktop.org serves .tar.gz and .tar.bz2 from a shared CDN key.
        GITLAB_ALT = {
            'libslirp': '32e0e5d31dc7ff32356a7e60e482d30423662c2bfc54483bddba503db7bc132d',
        }

        def get_source(name: str) -> Path:
            pin = sources[name]
            ext = '.tar.xz' if pin['url'].endswith('.tar.xz') else (
                '.tar.bz2' if pin['url'].endswith('.tar.bz2') else '.tar.gz'
            )
            return fetch_cached(
                pin['url'], pin['sha256'], work / f'{name}{ext}', dl_cache,
                alt_sha256=GITLAB_ALT.get(name),
            )

        def get_dep(name: str) -> Path:
            pin = inputs['deps'][name]
            return fetch_cached(pin['url'], pin['sha256'], work / name, dl_cache)

        # 1. Pinned Khronos headers (needed by libepoxy and QEMU)
        for rel in ('EGL/eglplatform.h', 'KHR/khrplatform.h'):
            pin = inputs['headers'][rel]
            target = sysroot / 'include' / rel
            fetch_cached(pin['url'], pin['sha256'], target, dl_cache)
            copy_files(lic / 'khronos', target)

        # 2. zlib + win-iconv (static)
        zlib_src = extract(get_dep('zlib.tar.xz'), work / 'zlib')
        build_zlib(zlib_src, sysroot, env)
        copy_license_files(lic / 'zlib', zlib_src, 'LICENSE')

        iconv_src = extract(get_dep('win-iconv.tar.gz'), work / 'win-iconv')
        build_win_iconv(iconv_src, sysroot, env)
        copy_license_files(lic / 'win-iconv', iconv_src, 'readme.txt')

        # 3. proxy-libintl (static)
        intl_src = extract(get_source('proxy-libintl'), work / 'proxy-libintl')
        meson_install(intl_src, cross, sysroot, env, ['--default-library=static'])
        copy_license_files(lic / 'proxy-libintl', intl_src, 'COPYING')

        # 4. libffi (static)
        ffi_src = extract(get_dep('libffi.tar.gz'), work / 'libffi')
        build_autotools_static(ffi_src, sysroot, env, ['--disable-docs'], 'libffi.pc', '-DFFI_STATIC_BUILD')
        copy_license_files(lic / 'libffi', ffi_src, 'LICENSE')

        # 5. pcre2 (static)
        pcre_src = extract(get_source('pcre2'), work / 'pcre2')
        build_autotools_static(
            pcre_src, sysroot, env,
            ['--enable-pcre2-8', '--disable-pcre2-16', '--disable-pcre2-32',
             '--disable-pcre2grep-callout', '--disable-jit'],
            'libpcre2-8.pc', '-DPCRE2_STATIC',
        )
        copy_license_files(lic / 'pcre2', pcre_src, 'LICENCE.md', 'LICENCE', 'COPYING')

        # 6. glib (shared)
        glib_src = extract(get_source('glib'), work / 'glib')
        glib_cross = write_cross_file(work / 'cross-glib.ini', sysroot, extra_c_args=['-DG_INTL_STATIC_COMPILATION'])
        meson_install(
            glib_src, glib_cross, sysroot, env,
            ['--default-library=shared', '-Dtests=false', '-Dman-pages=disabled',
             '-Ddocumentation=false', '-Dintrospection=disabled', '-Dnls=disabled',
             '-Dsysprof=disabled', '-Dglib_debug=disabled'],
        )
        copy_license_files(lic / 'glib', glib_src, 'COPYING')

        # 7. pixman (shared)
        pixman_src = extract(get_source('pixman'), work / 'pixman')
        meson_install(
            pixman_src, cross, sysroot, env,
            ['--default-library=shared', '-Dtests=disabled', '-Ddemos=disabled',
             '-Dgtk=disabled', '-Dlibpng=disabled'],
        )
        copy_license_files(lic / 'pixman', pixman_src, 'COPYING')

        # 8. libepoxy (shared)
        epoxy_src = extract(get_source('libepoxy'), work / 'libepoxy')
        meson_install(
            epoxy_src, cross, sysroot, env,
            ['--default-library=shared', '-Dglx=no', '-Degl=yes', '-Dtests=false', '-Ddocs=false'],
        )
        copy_license_files(lic / 'libepoxy', epoxy_src, 'COPYING')

        # 9. libslirp (shared, patched backlog=128)
        slirp_src = extract(get_source('libslirp'), work / 'libslirp')
        apply_patches(slirp_src, PATCHES / 'libslirp')
        meson_install(slirp_src, cross, sysroot, env, ['--default-library=shared'])
        copy_license_files(lic / 'libslirp', slirp_src, 'COPYRIGHT')

        # 10. virglrenderer (base, for QEMU headers & import library)
        virgl_archive = get_source('virglrenderer')
        build_virglrenderer(virgl_archive, work, sysroot, env, with_bridge=False)
        copy_license_files(lic / 'virglrenderer', work / 'virgl-base', 'COPYING')

        # 11. QEMU 11.2.0 (WHPX + VirGL + wgl-headless + slirp, minimal)
        qemu_src = extract(get_source('qemu'), work / 'qemu')
        apply_patches(qemu_src, PATCHES / 'qemu')
        qemu_build = work / 'qemu-build'
        qemu_build.mkdir()
        run(
            qemu_src / 'configure',
            '--target-list=x86_64-softmmu',
            '--cross-prefix=x86_64-w64-mingw32-',
            '--cc=x86_64-w64-mingw32-clang',
            '--without-default-features',
            '--enable-whpx',
            '--enable-pixman',
            '--enable-opengl',
            '--enable-virglrenderer',
            '--enable-slirp',
            '--disable-tcg',
            '--disable-tools',
            '--disable-guest-agent',
            '--disable-docs',
            '--disable-tests',
            '--disable-debug-info',
            '--disable-plugins',
            '--audio-drv-list=',
            f'--python={venv / "bin/python"}',
            f'--ninja={venv / "bin/ninja"}',
            f'--extra-cflags=-I{sysroot}/include',
            f'--extra-ldflags=-L{sysroot}/lib',
            cwd=qemu_build,
            env=env,
        )
        run('ninja', '-C', qemu_build, '-j', jobs(), 'qemu-system-x86_64.exe', env=env)

        qemu_exe = kit / 'bin/qemu-system-x86_64.exe'
        shutil.copy2(qemu_build / 'qemu-system-x86_64.exe', qemu_exe)
        run('x86_64-w64-mingw32-strip', '--strip-unneeded', qemu_exe, env=env)
        for fw in FIRMWARE:
            fw_path = qemu_src / 'pc-bios' / fw
            if not fw_path.is_file():
                raise RuntimeError(f'Missing QEMU firmware: {fw}')
            shutil.copy2(fw_path, kit / 'bin/share' / fw)

        copy_license_files(lic / 'qemu', qemu_src, 'COPYING', 'COPYING.LIB', 'LICENSE')
        mingw_share = llvm / 'x86_64-w64-mingw32/share/mingw32'
        copy_files(lic / 'llvm-mingw', llvm / 'LICENSE.TXT', *mingw_share.glob('COPYING*'))

        collect_dlls(
            [qemu_exe],
            [sysroot / 'bin', llvm / 'x86_64-w64-mingw32/bin'],
            kit / 'bin',
            env,
        )
        make_pc_relocatable(sysroot)
        (base_dir / '.ready').write_text('ok\n')


def write_provenance(kit: Path) -> None:
    dest = kit / 'provenance'
    copy_files(
        dest, ROOT / 'sources.json', PROTOCOL, ROOT / 'windows_host.py', ROOT / 'build_support.py',
    )
    copy_files(dest / 'windows', WINDOWS / 'inputs.json', WINDOWS / 'check_kit.py')
    copy_files(dest / 'encode', *(p for p in ENCODER.iterdir() if p.is_file()))
    copy_files(dest / 'winq4', *(WINQ4 / name for name in (*BRIDGE, 'requirements.txt')))
    for proj in ('qemu', 'libslirp', 'virglrenderer'):
        pdir = PATCHES / proj
        if pdir.is_dir():
            copy_files(dest / 'patches' / proj, *sorted(pdir.glob('*.patch')))
    binaries = [
        kit / 'bin/qemu-system-x86_64.exe',
        *sorted((kit / 'bin').glob('*.dll')),
        kit / HELPER,
    ]
    write_checksums(kit, binaries, dest / 'SHA256SUMS')


def pack_corresponding_sources(base_dir: Path, out_path: Path) -> None:
    """Pack upstream source tarballs + patches + recipe alongside test artifacts for GPL/LGPL."""
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp) / 'corresponding-source'
        stage.mkdir()
        dl_dir = base_dir / 'downloads'
        if dl_dir.is_dir():
            tarballs = stage / 'tarballs'
            tarballs.mkdir()
            for item in sorted(dl_dir.iterdir()):
                if item.name.endswith('llvm.tar.xz'):
                    continue
                shutil.copy2(item, tarballs / item.name)
        recipe = stage / 'recipe'
        copy_files(recipe, ROOT / 'sources.json', PROTOCOL, ROOT / 'windows_host.py', ROOT / 'build_support.py')
        copy_files(recipe / 'windows', WINDOWS / 'inputs.json', WINDOWS / 'check_kit.py')
        copy_files(recipe / 'winq4', *(WINQ4 / name for name in (*BRIDGE, 'requirements.txt')))
        copy_files(recipe / 'encode', *(p for p in ENCODER.iterdir() if p.is_file()))
        for proj in ('qemu', 'libslirp', 'virglrenderer'):
            pdir = PATCHES / proj
            if pdir.is_dir():
                copy_files(recipe / 'patches' / proj, *sorted(pdir.glob('*.patch')))
        out_path.parent.mkdir(parents=True, exist_ok=True)
        run('tar', '-C', stage, '--sort=name', '--mtime=@1', '--owner=0', '--group=0',
            '--numeric-owner', '-cf', out_path.with_suffix(''), '.')
        run('zstd', '-3', '-T2', '--rm', '-f', '-o', out_path, out_path.with_suffix(''))


def bridge(dest: Path, *, path: str | None = None) -> None:
    """Cross-build only the Windows virglrenderer bridge and host-encoder using cached base sysroot."""
    base_env = os.environ.get('APERTURE_WIN_BASE_DIR')
    if not base_env or not (Path(base_env) / '.ready').is_file():
        raise RuntimeError('Set APERTURE_WIN_BASE_DIR to a built Windows base directory')
    base_dir = Path(base_env).resolve()
    sysroot = base_dir / 'sysroot'
    dl_cache = base_dir / 'downloads'
    sources, inputs = load_pins()
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        env = {
            'PATH': path or os.environ['PATH'],
            'PKG_CONFIG': 'pkgconf',
            'PKG_CONFIG_LIBDIR': str(sysroot / 'lib/pkgconfig'),
            'PKG_CONFIG_PATH': '',
            'LC_ALL': 'C',
        }
        headers = work / 'headers'
        nv = inputs['headers']['nvEncodeAPI.h']
        fetch_cached(nv['url'], nv['sha256'], headers / 'nvEncodeAPI.h', dl_cache)
        virgl_pin = sources['virglrenderer']
        virgl_tgz = fetch_cached(virgl_pin['url'], virgl_pin['sha256'], work / 'virglrenderer.tar.gz', dl_cache)

        dll_out = build_virglrenderer(virgl_tgz, work, sysroot, env, with_bridge=True)
        helper_out = build_helper(work, headers, env)
        copy_files(dest, dll_out, helper_out)
        for name in (DLL, HELPER):
            print(f'{checksum(dest / name)}  {name}')


def build(dest: Path) -> None:
    sources, inputs = load_pins()
    base_env = os.environ.get('APERTURE_WIN_BASE_DIR')
    toolchain_env = os.environ.get('APERTURE_WIN_TOOLCHAIN_DIR')

    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        base_dir = Path(base_env).resolve() if base_env else (work / 'base')
        toolchain_dir = Path(toolchain_env).resolve() if toolchain_env else (work / 'toolchain')
        base_dir.mkdir(parents=True, exist_ok=True)
        toolchain_dir.mkdir(parents=True, exist_ok=True)

        if not (base_dir / '.ready').is_file():
            build_base(base_dir, toolchain_dir)

        llvm, venv = prepare_toolchain(toolchain_dir)
        sysroot = base_dir / 'sysroot'
        env = build_env(llvm, venv, sysroot)

        kit = work / 'kit'
        shutil.copytree(base_dir / 'kit', kit)

        # Build the bridge (libvirglrenderer-1.dll) and host-encoder.exe apart from QEMU.
        headers = work / 'headers'
        nv = inputs['headers']['nvEncodeAPI.h']
        nv_h = fetch_cached(nv['url'], nv['sha256'], headers / 'nvEncodeAPI.h', base_dir / 'downloads')
        virgl_pin = sources['virglrenderer']
        virgl_tgz = fetch_cached(
            virgl_pin['url'], virgl_pin['sha256'], work / 'virglrenderer.tar.gz', base_dir / 'downloads',
        )

        dll_out = build_virglrenderer(virgl_tgz, work, sysroot, env, with_bridge=True)
        helper_out = build_helper(work, headers, env)
        copy_files(kit / 'bin', dll_out)
        copy_files(kit, helper_out)
        collect_dlls(
            [kit / 'bin' / DLL, kit / HELPER],
            [sysroot / 'bin', llvm / 'x86_64-w64-mingw32/bin'],
            kit / 'bin',
            env,
        )

        copy_files(kit / 'LICENSES/aperture', ROOT.parents[1] / 'LICENSE', nv_h)
        write_provenance(kit)
        check_imports(kit)

        sources_out = os.environ.get('APERTURE_WIN_SOURCES_OUT')
        if sources_out:
            pack_corresponding_sources(base_dir, Path(sources_out).resolve())

        shutil.copytree(kit, dest)
