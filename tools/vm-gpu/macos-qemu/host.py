#!/usr/bin/env python3
import concurrent.futures
import hashlib
import json
from pathlib import Path
import subprocess as sp
import sys


kit = Path(sys.argv[1]).resolve()
opt = kit / 'opt'
qemu = opt / 'qemu-virgl/bin/qemu-system-aarch64'
worker = kit / 'render_server'
original = b'/opt/homebrew/Cellar/virglrenderer/main/libexec/virgl_render_server'


def install(item):
    name, spec = item
    archive = kit / (name + '.tgz')
    headers = ['-H', 'Authorization: Bearer QQ=='] if spec['url'].startswith('https://ghcr.io/') else []
    sp.run(['curl', '-fsSL', '--retry', '2', *headers, spec['url'], '-o', archive], check=True)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != spec['sha256']:
        raise ValueError(f'{name}: unexpected bottle digest')
    sp.run(['tar', 'xf', archive, '-C', kit], check=True)
    archive.unlink()
    version, = [p for p in (kit / name).iterdir() if p.is_dir()]
    (opt / name).symlink_to(version)


def relocate(path):
    linked = sp.check_output(['otool', '-L', path], text=True).splitlines()
    changes = []
    for line in linked[1 if path == qemu.resolve() else 2:]:
        src = line.strip().split(' (compatibility')[0]
        if src.startswith(('@@HOMEBREW_PREFIX@@/opt/', '/opt/homebrew/opt/')):
            dest = opt / src.split('/opt/')[1]
        elif src.startswith('@@HOMEBREW_CELLAR@@/'):
            dest = kit / src.split('/', 1)[1]
        else:
            continue
        changes.extend(['-change', src, dest])
        yield dest.resolve(strict=True)
    if path == qemu.resolve():
        for name in ['libangle', 'libepoxy-angle', 'virglrenderer']:
            changes.extend(['-rpath', f'@@HOMEBREW_PREFIX@@/opt/{name}/lib', opt / name / 'lib'])
    if changes:
        path.chmod(0o755)
        sp.run(['install_name_tool', *changes, path], check=True)
    needs_worker = path in (worker.resolve(), (opt / 'virglrenderer/lib/libvirglrenderer.1.dylib').resolve())
    if needs_worker:
        data = path.read_bytes()
        if data.count(original) != 1:
            raise ValueError(f'{path}: unexpected render server path')
        path.write_bytes(data.replace(original, bytes(worker).ljust(len(original), b'\0')))
    if changes or needs_worker:
        keep = ['--preserve-metadata=entitlements'] if path == qemu.resolve() else []
        sp.run(['codesign', '-fs', '-', *keep, path], check=True)


if len(bytes(worker)) > len(original) or ',' in str(kit) or ':' in str(kit):
    raise ValueError('Choose a shorter kit path without commas or colons')
kit.mkdir(mode=0o700)
opt.mkdir()
bottles = json.loads(Path(__file__).with_name('bottles.json').read_text())
with concurrent.futures.ThreadPoolExecutor(5) as pool:
    list(pool.map(install, bottles.items()))
worker.symlink_to(opt / 'virglrenderer/libexec/virgl_render_server')
driver = opt / 'kosmickrisp/lib/libvulkan_kosmickrisp.dylib'
pending = [qemu, worker, driver, opt / 'vulkan-loader/lib/libvulkan.1.dylib', *opt.glob('libangle/lib/*.dylib')]
seen = set()
while pending:
    path = pending.pop().resolve(strict=True)
    if path not in seen:
        seen.add(path)
        pending.extend(relocate(path))
manifest, = opt.glob('kosmickrisp/share/vulkan/icd.d/*.json')
icd = json.loads(manifest.read_text())
icd['ICD']['library_path'] = str(driver)
(kit / 'kosmic.json').write_text(json.dumps(icd))
sp.run([qemu, '--version'], check=True)
