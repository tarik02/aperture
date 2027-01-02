#!/usr/bin/env python3
"""check.py FILE WIDTH HEIGHT: reads the frame number that bench draws back from every decoded picture."""
import subprocess
import sys

path, width, height = sys.argv[1], *map(int, sys.argv[2:4])
size = 768 * 48


def numbers(top: int) -> list[int]:
    command = ['ffmpeg', '-v', 'error', '-i', path, '-vf', f'crop=768:48:0:{top},format=gray',
               '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']
    data = subprocess.run(command, stdout=subprocess.PIPE, check=True).stdout
    rows = (data[i:i + size] for i in range(0, len(data) - size + 1, size))
    return [sum((row[24 * 768 + 16 + 32 * bit] > 128) << bit for bit in range(24)) for row in rows]


# GL's rows go upwards on some paths.
got = max((numbers(0), numbers(height - 48)), key=lambda n: sum(a == i for i, a in enumerate(n)))
steps = [b - a for a, b in zip(got, got[1:])]
wrong = [(i, a) for i, a in enumerate(got) if a != i]
print(f'{path}: {len(got)} pictures, {len(got) - len(wrong)} as numbered, '
      f'{sum(s == 0 for s in steps)} repeated, {sum(s < 0 for s in steps)} backwards, '
      f'{sum(s > 1 for s in steps)} skips, wrong: {wrong[:8]}')
