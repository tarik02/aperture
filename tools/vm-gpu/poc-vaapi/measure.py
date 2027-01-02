#!/usr/bin/env python3
"""measure.py OUT.jsonl [MODE...]: every scenario three times, on the host (Linux) and in the guest.

Runs beside linux/run.sh or macos/vm.sh, and starts the guest itself, once a mode."""
import json
import os
import subprocess
import sys
import time

UHD = '-w 3840 -h 2160'
ENCODE = '-e vah264enc'
# Programs that run at once. `draw` is a session that only draws, 60 times a second.
SCENARIOS = {
    '1x1080': [f'{ENCODE}'],
    '1x4k': [f'{ENCODE} {UHD}'],
    'draw': ['-draw 1 -f 60'],
    'draw+1x1080@60': ['-draw 1 -f 60', f'{ENCODE} -f 60'],
    'draw+1x4k': ['-draw 1 -f 60', f'{ENCODE} {UHD}'],
    '3x1080@60': [f'{ENCODE} -f 60'] * 3,
    '2x4k': [f'{ENCODE} {UHD}'] * 2,
    '3x4k': [f'{ENCODE} {UHD}'] * 3,
    '6x1080': [f'{ENCODE}'] * 6,
}
MAC = sys.platform == 'darwin'
SCRIPT = './vm.sh' if MAC else './run.sh'
GUEST = '. /root/env.sh; ' if MAC else ''
MODES = {
    'host': None,
    'sync': ({}, ''),
    'async': ({'POC_VIDEO_ASYNC': '1'}, ''),
    'async+timelines': ({'POC_VIDEO_ASYNC': '1'}, 'POC_VIRGL_TIMELINE=1 '),
}
ROUNDS = int(os.environ.get('ROUNDS', 3))
SECONDS = 6


def run(mode: str, guest_env: str, programs: list[str]) -> list[dict]:
    where = 'host' if mode == 'host' else 'ssh'
    line = ' & '.join(f'{guest_env}vaapi-bench -t {SECONDS} -name {i} {p} 2>/dev/null' for i, p in enumerate(programs))
    out = subprocess.run([SCRIPT, where, f'{GUEST if where == "ssh" else ""}({line}; wait)'], capture_output=True, text=True, timeout=180).stdout
    return [json.loads(one) for one in out.splitlines() if one.startswith('{')]


def main() -> None:
    chosen = sys.argv[2:] or [m for m in MODES if m != 'host' or not MAC]
    with open(sys.argv[1], 'a') as out:
        for mode in chosen:
            guest_env = ''
            if MODES[mode]:
                env, guest_env = MODES[mode]
                if MAC:
                    env = {'POC_ENV': ' '.join(f'{k}={v}' for k, v in env.items())}
                subprocess.run([SCRIPT, 'stop'], capture_output=True)
                time.sleep(2)
                subprocess.run([SCRIPT, 'start'], env=os.environ | env, check=True, stdout=subprocess.DEVNULL)
            only = os.environ.get('ONLY', '').split()
            for name, programs in SCENARIOS.items():
                if only and name not in only:
                    continue
                for repeat in range(ROUNDS):
                    got = run(mode, guest_env, programs)
                    row = dict(mode=mode, scenario=name, repeat=repeat, load=os.getloadavg()[0], results=got)
                    print(json.dumps(row), file=out, flush=True)
                    fps = [r['fps'] for r in got]
                    print(mode, name, repeat, fps, [r['frame_ms']['p95'] for r in got], flush=True)


main()
