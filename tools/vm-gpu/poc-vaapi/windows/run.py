"""run.py KIT OUT.jsonl MODE ROUNDS [SCENARIO...]: one VM under the guard, ended by QMP.

MODE is how the guest's VA-API is encoded: sync, async or timelines. The bridge and VA-API take turns in
the same VM, with the same programs, and the one to begin changes each round. KIT has bin/, host-encoder.exe,
kernel, initrd, root.sqfs and key."""
import json
import os
import re
import secrets
import socket
import subprocess as sp
import sys
import time
from pathlib import Path

SSH = r'C:\Windows\System32\OpenSSH\ssh.exe'
CHECK = Path(__file__).with_name('check.py')
QUIET = 0x08000000  # CREATE_NO_WINDOW
UHD = '-w 3840 -h 2160'
ENCODE = {'vaapi': '-e vah264enc', 'bridge': '-bridge 1'}
DRAW = '-draw 1 -f 60'
SCENARIOS = {
    '1x1080': ['{e}'],
    '1x4k': ['{e} ' + UHD],
    '3x4k': ['{e} ' + UHD] * 3,
    'draw': [DRAW],
    'draw+1x4k': [DRAW, '{e} ' + UHD],
    # What a session is to keep up: forced keyframes, a change of bitrate, and pictures to look at.
    'proof': ['{e} -n 240 -k 30 -b 20000 -change 120,5000 -o /tmp/{p}.h264'],
    'proof4k': ['{e} ' + UHD + ' -n 240 -k 60 -o /tmp/{p}.h264'],
}
# Three encoders at 4K at once, killed at work. The bench goes by the name of its wrapped program, cut off after 15.
KILLED = ("for i in $(seq 20); do for n in 1 2 3; do vaapi-bench -t 20 -w 3840 -h 2160 -e vah264enc >/dev/null 2>&1 & done; "
          "sleep 1.$((RANDOM % 900 + 100)); pkill -9 -x .vaapi-bench-wr && echo -n .; wait; done 2>/dev/null")
ENV = {'sync': {}, 'async': {'POC_VIDEO_ASYNC': '1'}, 'timelines': {'POC_VIDEO_ASYNC': '1'}}

kit, out, mode, rounds = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), sys.argv[3], int(sys.argv[4])
chosen = sys.argv[5:] or ['1x1080', '1x4k', '3x4k', 'draw', 'draw+1x4k']
began = time.monotonic()


def say(*words):
    print(f'{time.monotonic() - began:7.2f}', *words, flush=True)


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def until_ssh(port, vm):
    while time.monotonic() - began < 60:
        if vm.poll() is not None:
            raise SystemExit(f'QEMU ended: {vm.returncode & 0xffffffff:#x}')
        try:
            with socket.create_connection(('127.0.0.1', port), 2) as s:
                s.settimeout(2)
                if s.recv(8).startswith(b'SSH-'):
                    return
        except OSError:
            pass
        time.sleep(.25)
    raise SystemExit('the guest did not come up')


def guest(port, line, seconds=60, stdin=b''):
    return sp.run([SSH, '-q', '-i', str(kit / 'key'), '-p', str(port), '-o', 'StrictHostKeyChecking=no',
                   '-o', 'UserKnownHostsFile=NUL', '-o', 'BatchMode=yes', 'root@127.0.0.1', line],
                  input=stdin, capture_output=True, timeout=seconds, creationflags=QUIET)


def main():
    encoder_key, texture_key = secrets.token_hex(32), secrets.token_hex(32)
    ssh_port, qmp_port = free_port(), free_port()
    clean = {k: v for k, v in os.environ.items() if not k.startswith(('APERTURE', 'POC'))}
    errors = {n: open(out.with_suffix(f'.{mode}.{n}.txt'), 'wb') for n in ('encoder', 'qemu')}
    encoder = sp.Popen([str(kit / 'host-encoder.exe')], cwd=kit, stdin=sp.PIPE, stdout=sp.PIPE, stderr=errors['encoder'],
                       env=clean | {'APERTURE_TEXTURE_KEY': texture_key}, creationflags=QUIET)
    encoder.stdin.write(encoder_key.encode())
    encoder.stdin.flush()
    encoder_port = int(encoder.stdout.readline())
    # As crates/cli/src/run/vm/windows.rs, without what only Aperture's guest needs.
    vm = sp.Popen([str(kit / 'bin/qemu-system-x86_64.exe'), '-L', 'bin/share', '-bios', 'qboot.rom',
                   '-machine', 'q35,accel=whpx', '-display', 'sdl,gl=on', '-device', 'virtio-vga-gl,blob=on,hostmem=1G',
                   '-name', 'Aperture-VAAPI-POC', '-no-reboot', '-nodefaults', '-cpu', 'host', '-smp', '4', '-m', '3072',
                   '-kernel', 'kernel', '-initrd', 'initrd', '-append', 'console=ttyS0 numa=off loglevel=4 panic=0',
                   '-serial', f'file:{out.with_suffix(f".{mode}.guest.txt")}',
                   '-drive', 'file=root.sqfs,format=raw,if=none,id=root,readonly=on', '-device', 'virtio-blk-pci,drive=root',
                   '-device', 'virtio-net-pci,netdev=n,romfile=', '-netdev', f'user,id=n,hostfwd=tcp:127.0.0.1:{ssh_port}-:22',
                   '-qmp', f'tcp:127.0.0.1:{qmp_port},server=on,wait=off'],
                  cwd=kit, stdin=sp.DEVNULL, stdout=errors['qemu'], stderr=sp.STDOUT, creationflags=QUIET,
                  env=clean | ENV[mode] | {'APERTURE_TEXTURE_KEY': texture_key, 'SDL_GRAB_KEYBOARD': '0',
                                           'OMARCHY_SDL_HOLD_WINDOWS_MS': '86400000'})
    good = True
    try:
        until_ssh(ssh_port, vm)
        say('guest is up')
        before = f'. /etc/profile; export HOME=/tmp BRIDGE={encoder_port}:{encoder_key}:{texture_key};'
        if mode == 'timelines':
            before += ' export POC_VIRGL_TIMELINE=1;'
        with open(out, 'a') as file:
            for turn in range(rounds):
                for name in chosen:
                    if name == 'killed':
                        done = guest(ssh_port, f'{before} {KILLED}', 120)
                        say('killed', done.stdout.decode().strip(), 'QEMU', vm.poll() or 'goes on')
                        continue
                    for path in ('vaapi', 'bridge') if turn % 2 else ('bridge', 'vaapi'):
                        programs = [p.format(e=ENCODE[path], p=f'{name}-{path}') for p in SCENARIOS[name]]
                        line = ' & '.join(f'vaapi-bench -t 6 -name {i} {p}' if '-n ' not in p else f'vaapi-bench -name {i} {p}'
                                          for i, p in enumerate(programs))
                        done = guest(ssh_port, f'{before} ({line}; wait)')
                        results = [json.loads(x) for x in done.stdout.decode().splitlines() if x.startswith('{')]
                        row = dict(mode=f'{path}-{mode}' if path == 'vaapi' else path, vm=mode, scenario=name, repeat=turn, results=results)
                        file.write(json.dumps(row) + '\n')
                        file.flush()
                        say(path, name, turn, [r['fps'] for r in results], [r['frame_ms']['p95'] for r in results])
                        if len(results) != len(programs):
                            good = False
                            # Keys are not to be seen in any output.
                            say('FAILED', re.sub(r'[0-9a-f]{64}', '…', done.stderr.decode(errors='replace'))[-1500:])
                            if vm.poll() is not None:
                                return False
                        for p, result in zip(programs, results):
                            if '-o ' not in p:
                                continue
                            say('  ', {k: v for k, v in result.items() if k.startswith(('mbit', 'keys', 'missed'))})
                            size = result['size'].replace('x', ' ')
                            target = p.split('-o ')[1].split()[0]
                            seen = guest(ssh_port, f'{before} python3 - {target} {size}; rm {target}', 90, CHECK.read_bytes())
                            say('  ', seen.stdout.decode().strip() or seen.stderr.decode()[-500:])
                            good &= seen.returncode == 0
                        if name == 'draw':
                            break  # nothing is encoded: one path is enough
        return good
    finally:
        if vm.poll() is None:
            with socket.create_connection(('127.0.0.1', qmp_port), 5) as s, s.makefile('rw') as f:
                f.readline()
                for command in ('qmp_capabilities', 'quit'):
                    f.write(json.dumps({'execute': command}) + '\n')
                    f.flush()
                    f.readline()
        try:
            say('QEMU exit', hex(vm.wait(15) & 0xffffffff))
        except sp.TimeoutExpired:
            say('QEMU KILLED')
            vm.kill()
        encoder.stdin.close()
        try:
            say('encoder exit', hex(encoder.wait(10) & 0xffffffff))
        except sp.TimeoutExpired:
            say('ENCODER KILLED')
            encoder.kill()
        for file in errors.values():
            file.close()


sys.exit(0 if main() else 1)
