"""Build the Apple Silicon QEMU + VirGL + VideoToolbox host kit from pinned sources."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
from subprocess import check_output
import sys
import tempfile

from build_support import ROOT, copy_files, fetch, run

SRC = ROOT / 'macos-qemu'
PATCHES = ROOT / 'patches'
SOURCES_FILE = ROOT / 'sources.json'
MACOS_MIN = '15.0'
JOBS = str(max(2, os.cpu_count() or 4))

BRIDGE_SOURCES = ('capture.c', 'encoder.c', 'header.c', 'metal.m', 'rings.c', 'server.c')
BRIDGE_HEADERS = ('encoder.h', 'header.h', 'rings.h', 'server.h')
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


def sdk_path() -> str:
    return check_output(['xcrun', '--show-sdk-path'], text=True).strip()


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


def git_checkout(dest: Path, url: str, commit: str) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    run('git', '-C', dest, 'init', '-q', '.')
    run('git', '-C', dest, 'fetch', '-q', '--depth', '1', url, commit)
    run('git', '-C', dest, '-c', 'advice.detachedHead=false', 'checkout', '-qf', 'FETCH_HEAD')


def patch_regex(path: Path, *pairs: tuple[str, str]) -> None:
    text = path.read_text()
    for old, new in pairs:
        text, count = re.subn(old, lambda _: new, text, flags=re.MULTILINE | re.DOTALL)
        if not count:
            raise ValueError(f'{path}: pattern not found: {old}')
    path.write_text(text)


def build_angle(sources: dict, work: Path, dest: Path) -> None:
    gn_dir = work / 'gn'
    git_checkout(gn_dir, sources['gn']['url'], sources['gn']['commit'])
    gn_env = {'CC': 'clang', 'CXX': 'clang++', 'LD': 'clang++', 'AR': 'ar'}
    run(sys.executable, 'build/gen.py', '--no-last-commit-position', '--allow-warnings', cwd=gn_dir, env=gn_env)
    run('ninja', '-j', JOBS, '-C', 'out', 'gn', cwd=gn_dir, env=gn_env)
    gn_bin = gn_dir / 'out/gn'

    src = work / 'angle'
    repos: dict[str, dict[str, str]] = dict(sources['angle']['repos'])
    root_spec = repos.pop('.')
    git_checkout(src, root_spec['url'], root_spec['commit'])

    paths = {src / rel: spec for rel, spec in repos.items()}
    nested = [p for p in paths if any(other in p.parents for other in paths if other != p)]
    top = [p for p in paths if p not in nested]
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(lambda p: git_checkout(p, paths[p]['url'], paths[p]['commit']), top))
    for p in nested:
        git_checkout(p, paths[p]['url'], paths[p]['commit'])

    (src / 'build/config/gclient_args.gni').write_text(
        'checkout_angle_internal = false\n'
        'checkout_angle_mesa = false\n'
        'checkout_angle_restricted_traces = false\n'
        'generate_location_tags = false\n'
        'checkout_android = false\n'
        'checkout_android_native_support = false\n'
        'checkout_google_benchmark = false\n'
        'checkout_openxr = false\n'
        'checkout_telemetry_dependencies = false\n'
    )
    py_bin = src / 'third_party/cpython3/host/bin'
    py_bin.mkdir(parents=True, exist_ok=True)
    for name in ('python3', 'python'):
        link = py_bin / name
        if link.exists() or link.is_symlink():
            link.unlink()
        link.symlink_to(sys.executable)
    rust_dir = src / 'third_party/rust-toolchain'
    rust_dir.mkdir(parents=True, exist_ok=True)
    (rust_dir / 'VERSION').write_text('rustc 0.0.0 (00000000 0000-00-00)\n')

    # Use Apple's system Xcode toolchain instead of Chromium's prebuilt clang.
    patch_regex(
        src / 'build/toolchain/apple/toolchain.gni',
        (r'^[ \t]+prefix = rebase_path', '#    prefix = rebase_path'),
        (r'^[ \t]+compiler_prefix = ', '#    compiler_prefix = '),
        (re.escape('_cc = "${prefix}clang"'), '_cc = "clang"'),
        (re.escape('_cxx = "${prefix}clang++"'), '_cxx = "clang++"'),
        (re.escape('cc = "${compiler_prefix}${_cc}"'), 'cc = "${_cc}"'),
        (re.escape('cxx = "${compiler_prefix}${_cxx}"'), 'cxx = "${_cxx}"'),
        ('ld = _cxx', 'ld = cxx'),
        (re.escape('nm = "${prefix}llvm-nm"'), 'nm = "nm"'),
        (re.escape('otool = "${prefix}llvm-otool"'), 'otool = "otool"'),
        (re.escape('_strippath = "${prefix}llvm-strip"'), '_strippath = "strip"'),
        (re.escape('_installnametoolpath = "${prefix}llvm-install-name-tool"'),
         '_installnametoolpath = "install_name_tool"'),
        (r'rebase_path\("//tools/clang/dsymutil/bin/dsymutil",\s+root_build_dir\)', '"dsymutil"'),
    )
    if 'rust_static_library.gni' in (src / 'testing/test.gni').read_text():
        patch_regex(src / 'testing/test.gni', (r'^import\("//build/rust/rust_static_library\.gni"\)', '#'))
    if 'sanitize_c_array_bounds' in (src / 'gni/angle.gni').read_text():
        patch_regex(src / 'gni/angle.gni', (r'# See https://crbug\.com/386992829.*?^  \}', ''))

    gn_args = (
        'mac_sdk_min="0" is_official_build=true is_clang=false '
        'treat_warnings_as_errors=false fatal_linker_warnings=false use_custom_libcxx=false '
        'angle_build_tests=false angle_enable_gl=true angle_enable_metal=false '
        'angle_enable_vulkan=false'
    )
    run(gn_bin, 'gen', 'out/Release', f'--args={gn_args}', cwd=src)
    run('ninja', '-j', JOBS, '-C', 'out/Release', 'libEGL', 'libGLESv2', cwd=src)

    if dest.exists():
        shutil.rmtree(dest)
    (dest / 'lib').mkdir(parents=True)
    for lib in ('libEGL.dylib', 'libGLESv2.dylib'):
        shutil.copy2(src / 'out/Release' / lib, dest / 'lib' / lib)
    shutil.copytree(src / 'include', dest / 'include')
    shutil.copy2(src / 'LICENSE', dest / 'LICENSE')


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


def otool_deps(path: Path) -> list[str]:
    lines = check_output(['otool', '-L', path], text=True).splitlines()[1:]
    return [line.strip().split()[0] for line in lines if line.strip()]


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

    # 1. pcre2 (static)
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

    # 2. glib (shared, using bundled gvdb + staged proxy-libintl)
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

    # 3. pixman (static)
    pixman = fetch_and_extract('pixman', sources['pixman'], tarballs, src_root, archive_dir)
    copy_licenses(pixman, licenses / 'pixman', 'COPYING')
    meson_build(
        pixman, prefix, env,
        '-Dtests=disabled', '-Ddemos=disabled', '-Dgtk=disabled',
        '-Dlibpng=disabled', '-Dopenmp=disabled', '-Dgnuplot=false',
        static=True,
    )

    # 4. dtc / libfdt (static)
    dtc = fetch_and_extract('dtc', sources['dtc'], tarballs, src_root, archive_dir)
    copy_licenses(dtc, licenses / 'dtc', 'GPL', 'BSD-2-Clause', 'README.license')
    meson_build(
        dtc, prefix, env,
        '-Dtools=false', '-Dyaml=disabled', '-Dvalgrind=disabled',
        '-Dpython=disabled', '-Dtests=false', '-Dstatic-build=true',
        static=True,
    )

    # 5. libslirp (static, patched listen backlog)
    slirp = fetch_and_extract('libslirp', sources['libslirp'], tarballs, src_root, archive_dir)
    copy_licenses(slirp, licenses / 'libslirp', 'COPYRIGHT', 'LICENSE')
    apply_patches(slirp, 'libslirp', SLIRP_PATCHES)
    meson_build(slirp, prefix, env, static=True)

    # 6. libepoxy (shared, EGL via ANGLE)
    epoxy = fetch_and_extract('libepoxy', sources['libepoxy'], tarballs, src_root, archive_dir)
    copy_licenses(epoxy, licenses / 'libepoxy', 'COPYING')
    meson_build(
        epoxy, prefix, env,
        '-Degl=yes', '-Dglx=no', '-Dx11=false', '-Dtests=false',
        f'-Dc_args=-I{angle_dir}/include',
        f'-Dc_link_args=-L{angle_dir}/lib',
    )

    # 7. virglrenderer (shared, VirGL + EGL only, no Venus/Neptune/render_server)
    virgl = fetch_and_extract('virglrenderer', sources['virglrenderer'], tarballs, src_root, archive_dir)
    copy_licenses(virgl, licenses / 'virglrenderer', 'COPYING')
    apply_patches(virgl, 'virglrenderer', VIRGL_PATCHES)
    meson_build(
        virgl, prefix, env,
        '-Dplatforms=egl', '-Dvenus=false', '-Dtests=false',
        '-Dvideo=false', '-Dvalgrind=false',
    )

    # 8. QEMU 11.2.0 (minimal arm64 HVF + VirGL + egl-headless, no Cocoa)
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

    # Collect only dylibs actually linked by qemu-system-aarch64 (transitively).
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
        for rpath in load_rpaths(target):
            if rpath != extra_rpath:
                changes.extend(['-delete_rpath', rpath])
        if extra_rpath and extra_rpath not in load_rpaths(target):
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
    copy_files(prov / 'macos-qemu', SRC / 'host.py', *(SRC / f for f in (*BRIDGE_SOURCES, *BRIDGE_HEADERS)))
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

    for binary in [qemu_bin, *sorted(lib_dir.glob('*.dylib'))]:
        for dep in otool_deps(binary):
            if 'Cocoa.framework' in dep or 'AppKit.framework' in dep:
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

    # Run portable C unit tests for header.c / protocol.h.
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
