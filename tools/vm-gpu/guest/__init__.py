"""Linux guest disk tools shared by the Nix and manual OCI builders."""

from __future__ import annotations

import subprocess
from pathlib import Path

from build_support import run


def squash(source: Path, dest: Path) -> None:
    # Larger blocks fill the guest's page cache with what nobody reads.
    run(
        'mksquashfs', source, dest, '-all-root', '-no-xattrs', '-comp', 'zstd',
        '-Xcompression-level', '15', '-b', '128K', '-processors', '2', '-noappend', '-no-progress',
        env={'SOURCE_DATE_EPOCH': '0'},
    )


def copy_store(dest: Path, *sources: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    run('cp', '-a', '--no-preserve=links', '--reflink=auto', *sources, dest)


def store_paths(*args: str | Path) -> list[Path]:
    return sorted(set(map(Path, subprocess.check_output(args, text=True).splitlines())))
