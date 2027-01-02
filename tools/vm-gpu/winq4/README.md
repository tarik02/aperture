# VirGL on Windows, with a way out for textures

`libvirglrenderer-1.dll` for the QEMU of [the Windows kit](../windows/README.md): [cmspam/winq-emu-virglrenderer](https://github.com/cmspam/winq-emu-virglrenderer/tree/e80354b8f5a0dedc62374b905a181874682659cc) with the WINQ v1.0.0 runtime patches, and the parts of this directory:

- `renderer.patch` hands the guest's markers to the bridge.
- `producer.c` is the bridge. It copies the marked framebuffer into D3D11 textures that the [encoder](../encode/README.md) opens by name.
- `bridge.h` is the memory the two processes share: which textures each source has now.
- `window.c` keeps QEMU's window hidden.
- `listen.c` lets more than one connection wait on a port that QEMU forwards.
- `exports.def` matches what this QEMU imports.

## Textures

The bridge needs `WGL_NV_DX_interop2` and `GL_EXT_memory_object_win32`, which the drivers of NVIDIA, AMD and Intel have. It makes its D3D11 device on the adapter that GL names, and tells the encoder which that is. Where either extension is missing it says so once, and the guest encodes its video itself.

Each of up to 16 sources has a texture shared with GL and two copies for the encoder, each with a keyed mutex: about 95 MiB at 3840×2160. Textures with a keyed mutex cannot be shared with GL, hence the one in between. The copies have names that are never used again, so a reader that comes late finds a texture gone rather than another's. Each is checked once more while its mutex is held.

A source that published nothing for 30 seconds gives way when a new one comes. A session's textures go with its VirGL context.

The encoder makes the shared memory and has to start before QEMU. Both files have to come from one build.

## No window

QEMU draws through WGL, for which SDL makes it a window. With `OMARCHY_SDL_HOLD_WINDOWS_MS` set to any positive number, this QEMU makes that window hidden, and shows it after a minute at most unless SDL reports that it was shown. The library has SDL report that as soon as the guest's driver starts, so the window is never shown, and has no button in the taskbar. A guest that does not get that far within a minute gets a visible window.

The window must not be shown and then covered, cloaked or given an empty region: Windows 11 rounds the timers of a process that shows nothing up to 15 ms, and VirGL waits for the GPU with timers of 1 ms.

## When the guest powers itself off

QEMU then crashes in NVIDIA's driver (`nvoglv64.dll`) as it exits, with WINQ's own library as well. Nothing is lost by it, but Windows writes a crash report. End the VM from the host instead.

## Build on Linux

`python3 tools/vm-gpu/build.py host DIR` builds the whole kit. For the library and the encoder alone, on x86_64 with CPython 3.12–3.14, curl, GNU tar, gzip, patch, pkgconf, zstd and [LLVM-MinGW](https://github.com/mstorsjo/llvm-mingw/releases/tag/20261215) UCRT on PATH:

```bash
work=$(mktemp -d)
python3 -m venv "$work/venv"
. "$work/venv/bin/activate"
python -m pip --isolated install --only-binary=:all: --require-hashes -r tools/vm-gpu/winq4/requirements.txt
python3 tools/vm-gpu/build.py windows-bridge "$work/out"
```

Downloads are checked against [inputs.json](../windows/inputs.json). Venus and VirGL's own video backend are left out. Put `libvirglrenderer-1.dll` into the kit's `bin` and `host-encoder.exe` beside it in the kit's root, and keep `virglrenderer-COPYING` with the kit's notices.

With a session open, the standard error of the two says `APV2 textures on <adapter>` and `APG4 NVENC H.264` or `APG4 Media Foundation H.264`, or the same with `H.265`. The rate an encoder is set to is no measurement: count the frames that arrive.
