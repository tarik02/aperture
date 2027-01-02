"""Build QEMU, virglrenderer, libslirp, libepoxy, and runtime dependencies from pinned sources."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
from subprocess import check_output
import sys

from angle import JOBS, git_checkout
from build_support import ROOT, fetch, run

PATCHES = ROOT / 'patches'
MACOS_MIN = '15.0'

QEMU_PATCHES = (
    '0010-hvf-reclaim.patch',
    '0011-macos-egl-headless.patch',
    '0012-virtio-gpu-fence-poll-1ms.patch',
)
VIRGL_PATCHES = (
    '0001-apv2-marker-hook.patch',
    '0002-angle-texture-multisample.patch',
    '0003-macos-load-aperture-bridge.patch',
)
SLIRP_PATCHES = ('0001-increase-listen-backlog.patch',)


def sdk_path() -> str:
    return check_output(['xcrun', '--show-sdk-path'], text=True).strip()


def otool_deps(path: Path) -> list[str]:
    lines = check_output(['otool', '-L', path], text=True).splitlines()[1:]
    return [line.strip().split()[0] for line in lines if line.strip()]


def build_env(prefix: Path) -> dict[str, str]:
    sdk = sdk_path()
    return {
        'MACOSX_DEPLOYMENT_TARGET': MACOS_MIN,
        'SDKROOT': sdk,
        'PKG_CONFIG_LIBDIR': f'{prefix}/lib/pkgconfig:{prefix}/share/pkgconfig',
        'PKG_CONFIG_PATH': '',
        'CFLAGS': f'-O2 -I{prefix}/include',
        'CXXFLAGS': f'-O2 -I{prefix}/include',
        'LDFLAGS': f'-L{prefix}/lib',
        'CMAKE_IGNORE_PREFIX_PATH': '/opt/homebrew:/usr/local',
    }


def write_system_pcs(prefix: Path, angle_dir: Path) -> None:
    sdk = sdk_path()
    pc_dir = prefix / 'lib/pkgconfig'
    pc_dir.mkdir(parents=True, exist_ok=True)
    (pc_dir / 'libffi.pc').write_text(
        f'Name: libffi\nDescription: macOS SDK libffi\nVersion: 3.4.2\n'
        f'Cflags: -I{sdk}/usr/include/ffi\nLibs: -lffi\n'
    )
    (pc_dir / 'zlib.pc').write_text(
        f'Name: zlib\nDescription: macOS SDK zlib\nVersion: 1.2.12\n'
        f'Cflags: -I{sdk}/usr/include\nLibs: -lz\n'
    )
    (pc_dir / 'egl.pc').write_text(
        f'Name: egl\nDescription: ANGLE EGL\nVersion: 1.5\n'
        f'Cflags: -I{angle_dir}/include\nLibs: -L{angle_dir}/lib -lEGL\n'
    )
    (pc_dir / 'glesv2.pc').write_text(
        f'Name: glesv2\nDescription: ANGLE GLESv2\nVersion: 3.0\n'
        f'Cflags: -I{angle_dir}/include\nLibs: -L{angle_dir}/lib -lGLESv2\n'
    )


def fetch_and_extract(
    name: str, spec: dict, tarballs: Path, into: Path, archive_dir: Path | None
) -> Path:
    dest = into / name
    if 'git' in spec:
        git_checkout(dest, spec['git'], spec['commit'])
        if archive_dir is not None:
            archive_dir.mkdir(parents=True, exist_ok=True)
            ver = spec.get('version', spec['commit'][:12])
            run(
                'git', '-C', dest, 'archive', '--format=tar.gz',
                f'--prefix={name}-{ver}/', '-o', archive_dir / f'{name}-{ver}.tar.gz', 'HEAD',
            )
        return dest
    filename = spec['url'].rsplit('/', 1)[-1]
    archive = tarballs / filename
    if not archive.exists():
        fetch(spec['url'], spec['sha256'], archive)
    if archive_dir is not None:
        archive_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(archive, archive_dir / filename)
    dest.mkdir(parents=True)
    run('tar', 'xf', archive, '-C', dest, '--strip-components', '1')
    return dest


def apply_patches(source_dir: Path, project: str, names: tuple[str, ...]) -> None:
    for name in names:
        run('patch', '-p1', '-F0', '-i', PATCHES / project / name, cwd=source_dir)


def copy_licenses(source_dir: Path, dest_dir: Path, *names: str) -> None:
    dest_dir.mkdir(parents=True, exist_ok=True)
    copied = False
    for name in names:
        for path in source_dir.glob(name):
            if path.is_file():
                shutil.copy2(path, dest_dir / path.name)
                copied = True
    if not copied:
        raise ValueError(f'{source_dir}: no license file matched {names}')


def meson_build(
    source_dir: Path, prefix: Path, env: dict[str, str], *extra_args: str, static: bool = False
) -> None:
    build = source_dir / '_build'
    library = 'static' if static else 'shared'
    run(
        'meson', 'setup', build,
        f'--prefix={prefix}', '--libdir=lib', '--buildtype=release',
        f'--default-library={library}', '--wrap-mode=nodownload',
        *extra_args,
        cwd=source_dir, env=env,
    )
    run('ninja', '-j', JOBS, '-C', build, env=env)
    run('ninja', '-C', build, 'install', env=env)


def build_qemu_stack(
    sources: dict, work: Path, angle_dir: Path, dest: Path, archive_dir: Path | None
) -> None:
    tarballs = work / 'tarballs'
    src_root = work / 'src'
    prefix = work / 'prefix'
    licenses = work / 'LICENSES'
    tarballs.mkdir(parents=True)
    src_root.mkdir(parents=True)
    prefix.mkdir(parents=True)

    env = build_env(prefix)
    write_system_pcs(prefix, angle_dir)

    pcre2 = fetch_and_extract('pcre2', sources['pcre2'], tarballs, src_root, archive_dir)
    copy_licenses(pcre2, licenses / 'pcre2', 'LICENCE.md', 'COPYING')
    run(
        './configure', f'--prefix={prefix}', '--disable-shared', '--enable-static',
        '--disable-cpp', '--disable-jit', '--disable-pcre2grep-libz', '--disable-pcre2grep-libbz2',
        '--enable-pcre2-8',
        cwd=pcre2, env=env,
    )
    run('make', f'-j{JOBS}', cwd=pcre2, env=env)
    run('make', 'install', cwd=pcre2, env=env)

    glib = fetch_and_extract('glib', sources['glib'], tarballs, src_root, archive_dir)
    copy_licenses(glib, licenses / 'glib', 'COPYING')
    intl = fetch_and_extract('proxy-libintl', sources['proxy-libintl'], tarballs, src_root, archive_dir)
    copy_licenses(intl, licenses / 'proxy-libintl', 'COPYING')
    shutil.copytree(intl, glib / 'subprojects/proxy-libintl')
    meson_build(
        glib, prefix, env,
        '-Dtests=false', '-Dglib_debug=disabled', '-Dintrospection=disabled',
        '-Dnls=disabled', '-Dman-pages=disabled', '-Ddocumentation=false',
        '-Ddtrace=disabled', '-Dsystemtap=disabled', '-Dsysprof=disabled',
        '-Dlibmount=disabled', '-Dselinux=disabled', '-Dxattr=false',
    )

    pixman = fetch_and_extract('pixman', sources['pixman'], tarballs, src_root, archive_dir)
    copy_licenses(pixman, licenses / 'pixman', 'COPYING')
    meson_build(
        pixman, prefix, env,
        '-Dtests=disabled', '-Ddemos=disabled', '-Dgtk=disabled',
        '-Dlibpng=disabled', '-Dopenmp=disabled', '-Dgnuplot=false',
        static=True,
    )

    dtc = fetch_and_extract('dtc', sources['dtc'], tarballs, src_root, archive_dir)
    copy_licenses(dtc, licenses / 'dtc', 'GPL', 'BSD-2-Clause', 'README.license')
    meson_build(
        dtc, prefix, env,
        '-Dtools=false', '-Dyaml=disabled', '-Dvalgrind=disabled',
        '-Dpython=disabled', '-Dtests=false', '-Dstatic-build=true',
        static=True,
    )

    slirp = fetch_and_extract('libslirp', sources['libslirp'], tarballs, src_root, archive_dir)
    copy_licenses(slirp, licenses / 'libslirp', 'COPYRIGHT', 'LICENSE')
    apply_patches(slirp, 'libslirp', SLIRP_PATCHES)
    meson_build(slirp, prefix, env, static=True)

    epoxy = fetch_and_extract('libepoxy', sources['libepoxy'], tarballs, src_root, archive_dir)
    copy_licenses(epoxy, licenses / 'libepoxy', 'COPYING')
    meson_build(
        epoxy, prefix, env,
        '-Degl=yes', '-Dglx=no', '-Dx11=false', '-Dtests=false',
        f'-Dc_args=-I{angle_dir}/include',
        f'-Dc_link_args=-L{angle_dir}/lib',
    )

    virgl = fetch_and_extract('virglrenderer', sources['virglrenderer'], tarballs, src_root, archive_dir)
    copy_licenses(virgl, licenses / 'virglrenderer', 'COPYING')
    apply_patches(virgl, 'virglrenderer', VIRGL_PATCHES)
    meson_build(
        virgl, prefix, env,
        '-Dplatforms=egl', '-Dvenus=false', '-Dtests=false',
        '-Dvideo=false', '-Dvalgrind=false',
    )

    qemu = fetch_and_extract('qemu', sources['qemu'], tarballs, src_root, archive_dir)
    copy_licenses(qemu, licenses / 'qemu', 'LICENSE', 'COPYING*')
    apply_patches(qemu, 'qemu', QEMU_PATCHES)
    qemu_build = work / 'qemu-build'
    qemu_build.mkdir()
    run(
        qemu / 'configure',
        f'--prefix={prefix}',
        f'--python={sys.executable}',
        '--cc=clang',
        '--host-cc=clang',
        '--target-list=aarch64-softmmu',
        '--enable-hvf',
        '--disable-tcg',
        '--disable-pvg',
        '--disable-rust',
        '--disable-download',
        '--disable-tests',
        '--disable-docs',
        '--disable-debug-info',
        '--disable-werror',
        '--disable-bsd-user',
        '--disable-guest-agent',
        '--disable-tools',
        '--disable-cocoa',
        '--disable-sdl',
        '--disable-gtk',
        '--disable-curses',
        '--disable-vnc',
        '--disable-spice',
        '--disable-dbus-display',
        '--audio-drv-list=',
        '--disable-coreaudio',
        '--disable-nettle',
        '--disable-gcrypt',
        '--disable-gnutls',
        '--disable-libssh',
        '--disable-libusb',
        '--disable-vde',
        '--disable-curl',
        '--disable-capstone',
        '--disable-zstd',
        '--disable-lzo',
        '--disable-snappy',
        '--disable-bzip2',
        '--disable-png',
        '--disable-vhost-user',
        '--disable-slirp-smbd',
        '--disable-libnfs',
        '--disable-libiscsi',
        '--disable-rbd',
        '--disable-smartcard',
        '--disable-usb-redir',
        '--disable-bochs',
        '--disable-cloop',
        '--disable-dmg',
        '--disable-qcow1',
        '--disable-vdi',
        '--disable-vvfat',
        '--disable-qed',
        '--disable-parallels',
        '--enable-pixman',
        '--enable-slirp',
        '--enable-opengl',
        '--enable-virglrenderer',
        '--enable-fdt=system',
        '--enable-malloc=system',
        f'--extra-cflags=-I{prefix}/include -I{angle_dir}/include',
        f'--extra-ldflags=-L{prefix}/lib -L{angle_dir}/lib -Wl,-headerpad_max_install_names',
        cwd=qemu_build, env=env,
    )
    run('ninja', '-j', JOBS, '-C', qemu_build, 'qemu-system-aarch64', env=env)

    if dest.exists():
        shutil.rmtree(dest)
    (dest / 'bin').mkdir(parents=True)
    (dest / 'lib').mkdir(parents=True)
    (dest / 'share/qemu').mkdir(parents=True)

    qemu_bin = qemu_build / 'qemu-system-aarch64'
    shutil.copy2(qemu_bin, dest / 'bin/qemu-system-aarch64')

    prefix_lib = (prefix / 'lib').resolve()
    pending = [qemu_bin]
    copied: set[str] = set()
    while pending:
        cur = pending.pop()
        for dep in otool_deps(cur):
            if dep.startswith(('/System/Library/', '/usr/lib/')):
                continue
            dep_name = Path(dep).name
            cand = Path(dep)
            if dep.startswith('@rpath/'):
                cand = prefix_lib / dep.removeprefix('@rpath/')
            elif dep.startswith('@loader_path/'):
                cand = cur.parent / dep.removeprefix('@loader_path/')
            real = cand.resolve()
            if not real.is_relative_to(prefix_lib):
                raise ValueError(f'{cur}: unexpected build dependency {dep}')
            if dep_name not in copied:
                copied.add(dep_name)
                shutil.copy2(real, dest / 'lib' / dep_name)
                pending.append(real)

    shutil.copytree(prefix / 'include/virgl', dest / 'include/virgl')
    shutil.copytree(licenses, dest / 'LICENSES')
