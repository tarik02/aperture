from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
from pathlib import Path
from typing import IO

ROOT = Path(__file__).resolve().parent


def run(
    *args: str | Path,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    stdin: IO | None = None,
    stdout: IO | int | None = None,
    stderr: IO | int | None = None,
) -> None:
    subprocess.run(
        args,
        check=True,
        cwd=cwd,
        env={**os.environ, **env} if env else None,
        stdin=stdin,
        stdout=stdout,
        stderr=stderr,
    )


def checksum(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(url: str, sha256: str, dest: Path, *, headers: list[str] | None = None) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    options = [arg for header in headers or [] for arg in ('-H', header)]
    run('curl', '-fsSL', '--retry', '3', *options, '-o', dest, url)
    if checksum(dest) != sha256:
        raise ValueError(f'{dest.name}: SHA-256 mismatch')


def copy_files(dest: Path, *sources: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    for source in sources:
        shutil.copy2(source, dest)


def write_checksums(directory: Path, files: list[Path], manifest: Path) -> None:
    lines = [f'{checksum(path)}  {path.relative_to(directory)}\n' for path in files]
    manifest.write_text(''.join(lines))
