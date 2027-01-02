"""Check PE imports of a Windows host kit and (on Windows) smoke-test QEMU."""

from __future__ import annotations

import os
import struct
import subprocess
import sys
from pathlib import Path

WINDOWS_SYSTEM_DLLS = {
    'advapi32.dll',
    'bcrypt.dll',
    'cfgmgr32.dll',
    'combase.dll',
    'crypt32.dll',
    'd3d11.dll',
    'dbghelp.dll',
    'dnsapi.dll',
    'dxgi.dll',
    'gdi32.dll',
    'imm32.dll',
    'iphlpapi.dll',
    'kernel32.dll',
    'mf.dll',
    'mfplat.dll',
    'msvcrt.dll',
    'netapi32.dll',
    'ntdll.dll',
    'ole32.dll',
    'oleaut32.dll',
    'opengl32.dll',
    'pathcch.dll',
    'powrprof.dll',
    'psapi.dll',
    'rpcrt4.dll',
    'secur32.dll',
    'setupapi.dll',
    'shell32.dll',
    'shlwapi.dll',
    'ucrtbase.dll',
    'user32.dll',
    'userenv.dll',
    'version.dll',
    'winhttp.dll',
    'winmm.dll',
    'ws2_32.dll',
}


def is_windows_system_dll(name: str) -> bool:
    lower = name.lower()
    if lower in WINDOWS_SYSTEM_DLLS:
        return True
    return lower.startswith(('api-ms-win-', 'ext-ms-win-'))


def pe_imports(path: Path) -> list[str]:
    """Read imported DLL names directly from a PE32+ executable or DLL."""
    data = path.read_bytes()
    if data[:2] != b'MZ':
        raise ValueError(f'{path}: not a PE file')
    pe_off = struct.unpack_from('<I', data, 0x3C)[0]
    if data[pe_off : pe_off + 4] != b'PE\0\0':
        raise ValueError(f'{path}: invalid PE signature')
    num_sections = struct.unpack_from('<H', data, pe_off + 6)[0]
    opt_size = struct.unpack_from('<H', data, pe_off + 20)[0]
    opt_off = pe_off + 24
    magic = struct.unpack_from('<H', data, opt_off)[0]
    if magic != 0x20B:
        raise ValueError(f'{path}: expected PE32+ (x64), got 0x{magic:x}')
    # Import directory is DataDirectory[1] at offset 112 + 8 in PE32+ optional header.
    import_rva, import_size = struct.unpack_from('<II', data, opt_off + 120)
    if not import_rva or not import_size:
        return []

    sec_off = opt_off + opt_size
    sections: list[tuple[int, int, int]] = []
    for i in range(num_sections):
        off = sec_off + i * 40
        vsize, vaddr, raw_size, raw_ptr = struct.unpack_from('<IIII', data, off + 8)
        sections.append((vaddr, max(vsize, raw_size), raw_ptr))

    def rva_to_off(rva: int) -> int:
        for vaddr, span, raw_ptr in sections:
            if vaddr <= rva < vaddr + span:
                return raw_ptr + (rva - vaddr)
        raise ValueError(f'{path}: unmapped RVA 0x{rva:x}')

    names: list[str] = []
    cur = rva_to_off(import_rva)
    while True:
        orig_first, ts, fwd, name_rva, first = struct.unpack_from('<IIIII', data, cur)
        if not (orig_first or ts or fwd or name_rva or first):
            break
        name_off = rva_to_off(name_rva)
        end = data.index(b'\0', name_off)
        names.append(data[name_off:end].decode('ascii'))
        cur += 20
    return names


def check_imports(kit: Path) -> None:
    bin_dir = kit / 'bin'
    kit_dlls = {p.name.lower() for p in bin_dir.glob('*.dll')}
    targets = [bin_dir / 'qemu-system-x86_64.exe', *sorted(bin_dir.glob('*.dll'))]
    helper = kit / 'host-encoder.exe'
    if helper.is_file():
        targets.append(helper)

    system32 = Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'System32'
    bad: list[str] = []
    for target in targets:
        imports = pe_imports(target)
        print(f'{target.relative_to(kit)}: {", ".join(sorted(imports))}')
        for dll in imports:
            low = dll.lower()
            if low in kit_dlls:
                continue
            if is_windows_system_dll(low):
                if sys.platform == 'win32' and not low.startswith(('api-ms-win-', 'ext-ms-win-')):
                    if not (system32 / low).is_file():
                        bad.append(f'{target.name} -> {dll} (missing from System32)')
                continue
            bad.append(f'{target.name} -> {dll}')
    if bad:
        raise RuntimeError('Unexpected DLL imports:\n  ' + '\n  '.join(bad))


def smoke_windows(kit: Path) -> None:
    qemu = kit / 'bin/qemu-system-x86_64.exe'
    ver = subprocess.run([str(qemu), '--version'], check=True, capture_output=True, text=True)
    print(ver.stdout.strip())
    if '11.2.0' not in ver.stdout:
        raise RuntimeError(f'Unexpected QEMU version: {ver.stdout}')

    accels = subprocess.run([str(qemu), '-accel', 'help'], check=True, capture_output=True, text=True)
    print(accels.stdout.strip())
    if 'whpx' not in accels.stdout.split():
        raise RuntimeError(f'WHPX missing from -accel help: {accels.stdout}')

    displays = subprocess.run([str(qemu), '-display', 'help'], check=True, capture_output=True, text=True)
    print(displays.stdout.strip())
    listed = set(displays.stdout.split())
    if 'wgl-headless' not in listed:
        raise RuntimeError(f'wgl-headless missing from -display help: {displays.stdout}')
    if 'sdl' in listed:
        raise RuntimeError(f'sdl should not be built: {displays.stdout}')

    helper = kit / 'host-encoder.exe'
    res = subprocess.run([str(helper)], input=b'', capture_output=True)
    if res.returncode == 0:
        raise RuntimeError('host-encoder.exe should fail on empty stdin')


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(f'usage: {sys.argv[0]} KIT_DIR')
    kit = Path(sys.argv[1]).resolve()
    check_imports(kit)
    if sys.platform == 'win32':
        smoke_windows(kit)
    print('kit check passed')


if __name__ == '__main__':
    main()
