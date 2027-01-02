"""Build ANGLE (OpenGL/CGL backend) from pinned Chromium commits."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import re
import shutil
import sys

from build_support import run

JOBS = str(max(2, os.cpu_count() or 4))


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
    run(
        sys.executable, 'build/gen.py', '--no-last-commit-position', '--allow-warnings',
        cwd=gn_dir, env=gn_env,
    )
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
