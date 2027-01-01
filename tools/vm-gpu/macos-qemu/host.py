#!/usr/bin/env python3
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess as sp


src = Path(__file__).resolve().parent
kit = Path('kit')
opt = Path('opt')
qemu = opt / 'qemu-virgl/bin/qemu-system-aarch64'
worker = opt / 'virglrenderer/libexec/virgl_render_server'
renderer = opt / 'virglrenderer/lib/libvirglrenderer.1.dylib'
epoxy = opt / 'libepoxy-angle/lib/libepoxy.0.dylib'
bridge = Path('bridge')
driver = opt / 'kosmickrisp/lib/libvulkan_kosmickrisp.dylib'
dxmt = opt / 'virglrenderer/libexec/dxmt/lib/libdxmt-native.dylib'


def fetch(archive, spec):
    headers = ['-H', 'Authorization: Bearer QQ=='] if spec['url'].startswith('https://ghcr.io/') else []
    sp.run(['curl', '-fsSL', '--retry', '3', *headers, spec['url'], '-o', archive], check=True)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != spec['sha256']:
        raise ValueError(f'{archive}: unexpected digest')


def install(item):
    name, spec = item
    archive = Path(name + '.tgz')
    fetch(archive, spec)
    dest = opt / name
    dest.mkdir()
    sp.run(['tar', 'xf', archive, '-C', dest, '--strip-components', '2'], check=True)


def dependency(path, name):
    if name.startswith('@@HOMEBREW_PREFIX@@/opt/'):
        target = Path(name.split('/', 1)[1])
    elif name.startswith('@@HOMEBREW_CELLAR@@/'):
        _, formula, _, rest = name.split('/', 3)
        target = opt / formula / rest
    elif name.startswith('@loader_path/'):
        target = path.parent / name.split('/', 1)[1]
    elif name.startswith(('/System/Library/', '/usr/lib/', '@executable_path/')):
        return None
    else:
        raise ValueError(f'{path}: unexpected dependency {name}')

    if path == bridge / qemu.name and target == renderer:
        return bridge / 'renderer.dylib'
    if path == bridge / 'renderer.dylib' and target == epoxy:
        return bridge / 'bridge.dylib'
    return target


def load_commands(path):
    cmd = ''
    for line in sp.check_output(['otool', '-l', path], text=True).splitlines():
        line = line.strip()
        if line.startswith('cmd '):
            cmd = line.split()[1]
        elif line.startswith(('name ', 'path ')) and (cmd.endswith('_DYLIB') or cmd == 'LC_RPATH'):
            yield cmd, line.split()[1]


def relocate(path):
    dest = kit / path
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(path, dest)
    dest.chmod(0o755)
    changes = []
    for cmd, name in load_commands(path):
        if cmd == 'LC_ID_DYLIB':
            changes.extend(['-id', '@loader_path/' + path.name])
            continue
        target = dependency(path, name)
        if target is None:
            continue
        if cmd != 'LC_RPATH':
            yield target
        relative = '@loader_path/' + os.path.relpath(target, path.parent)
        if relative != name:
            changes.extend(['-rpath' if cmd == 'LC_RPATH' else '-change', name, relative])
    if changes:
        sp.run(['install_name_tool', *changes, dest], check=True)

    # VirGL embeds these as C strings, not Mach-O load commands. The CLI sets cwd to the kit.
    if path in (worker, renderer, bridge / 'renderer.dylib'):
        data = dest.read_bytes()
        for old, new in [
            (b'/opt/homebrew/Cellar/virglrenderer/main/libexec/virgl_render_server', b'./render_server'),
            (b'/opt/homebrew/' + bytes(dxmt), b'./' + bytes(dxmt)),
        ]:
            if data.count(old) != 1 or len(new) > len(old):
                raise ValueError(f'{path}: unexpected VirGL path {old}')
            data = data.replace(old, new.ljust(len(old), b'\0'))
        dest.write_bytes(data)

    keep = ['--preserve-metadata=entitlements'] if path.name == qemu.name else []
    sp.run(['codesign', '-fs', '-', *keep, dest], check=True)
    sp.run(['codesign', '--verify', dest], check=True)
    if path.name == qemu.name:
        entitlements = sp.check_output(['codesign', '-d', '--entitlements', '-', '--xml', dest])
        if not plistlib.loads(entitlements).get('com.apple.security.hypervisor'):
            raise ValueError(f'{path}: missing hypervisor entitlement')


def package():
    kit.mkdir()
    opt.mkdir()
    bottles = json.loads((src / 'bottles.json').read_text())
    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        list(pool.map(install, bottles.items()))
    sp.run(['bash', src / 'bridge.sh'], check=True)
    if os.getenv('APERTURE_BUILD_HVF_RECLAIM') == '1':
        work = Path('reclaim')
        work.mkdir()
        for name, spec in json.loads((src / 'reclaim.json').read_text()).items():
            fetch(work / name, spec)
        sp.run(['bash', src / 'reclaim.sh'], check=True)
        (kit / 'hvf-reclaim-v1').touch()

    pending = [
        qemu, bridge / qemu.name, worker, dxmt, driver,
        opt / 'vulkan-loader/lib/libvulkan.1.dylib', *opt.glob('libangle/lib/*.dylib'),
    ]
    seen = set()
    while pending:
        path = pending.pop().resolve(strict=True).relative_to(Path.cwd())
        if path not in seen:
            seen.add(path)
            pending.extend(relocate(path))

    for link in opt.glob('*/lib/*.dylib'):
        if link.is_symlink() and link.resolve().relative_to(Path.cwd()) in seen:
            (kit / link).symlink_to(os.path.relpath(link.resolve(), link.parent))
    (kit / 'render_server').symlink_to(worker)
    manifest, = opt.glob('kosmickrisp/share/vulkan/icd.d/*.json')
    icd = json.loads(manifest.read_text())
    icd['ICD']['library_path'] = './' + str(driver)
    (kit / 'kosmic.json').write_text(json.dumps(icd))

    for folder in opt.iterdir():
        (kit / folder).mkdir(exist_ok=True)
        for file in folder.iterdir():
            if file.is_file():
                shutil.copyfile(file, kit / file)
    for folder in ['jpeg-turbo/share/doc', 'lzo/share/doc']:
        shutil.copytree(opt / folder, kit / opt / folder)
    # Direct Linux boot needs no UEFI flash images or descriptors.
    share = opt / 'qemu-virgl/share/qemu'
    shutil.copytree(share, kit / share, ignore=shutil.ignore_patterns('*.fd', 'firmware'))


if __name__ == '__main__':
    package()
