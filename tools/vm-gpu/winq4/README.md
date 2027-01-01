# Windows VirGL → NVENC bridge (APG1)

For one watched window per session and up to three concurrent sessions of one trusted owner in one Linux VM, on Windows x64 with WHPX and a single NVIDIA GPU supporting WGL_NV_DX_interop2, D3D11.1 and NVENC API 13. The browser, compositor and runner stay in the guest. The stream avoids CPU readback of raw frames; there is still a GL blit and two GPU copies. Explicit screenshots are separate.

## Cross-build on Linux

For the full [Windows host kit](../windows/README.md), `python3 tools/vm-gpu/build.py host DIR` automates these steps. To build just the DLL and helper, use a scratch directory on x86_64 Linux with CPython 3.12–3.14, curl, GNU tar, gzip, patch, pkgconf, zstd and LLVM-MinGW UCRT on PATH. The toolchain tested on Debian trixie was `llvm-mingw-20261215-ucrt-ubuntu-22.04-x86_64.tar.xz` from [mstorsjo/llvm-mingw](https://github.com/mstorsjo/llvm-mingw/releases/tag/20261215), SHA256 `7f4e94c4c3a22644d55d161c15c3c0cb4aae2373a83af87e460bb8c0af7058be`. Put its `bin` first on PATH. From the repository root:

```bash
set -euo pipefail
work=$(mktemp -d)
python3 -m venv "$work/venv"
. "$work/venv/bin/activate"
python -m pip --isolated install --only-binary=:all: --require-hashes -r tools/vm-gpu/winq4/requirements.txt
python3 tools/vm-gpu/build.py windows-bridge "$work/out"
```

The output directory must not exist. The script downloads and checksums source archives and headers, applies the nine WINQ patches to its pinned VirGL fork, then applies `renderer.patch` and builds the DLL with Meson. `exports.def` matches this QEMU executable's imports. Venus and the renderer's own video backend are disabled. `helper.patch` modifies **copies** of the original TCP encoder in `../encode/{server,windows}.c`. Do not pre-apply it: the build uses `patch --forward` and fails if already applied. The resulting helper only speaks APG1.

## Install in a private copy of the kit

Start with [the Windows kit](../windows/README.md) using exactly `winq-emu-alpha10-portable.zip` from try-omarchy-windows v1.0.0. Keep its original support DLLs, licenses and provenance. Use the [VM CLI](../CLI.md) and a guest initrd, compositor and runner built for `--gpu-frames`; the stock guest image alone is insufficient. While the VM is stopped, install **both** binaries from the same build (`$work/out`):

- `libvirglrenderer-1.dll` → `bin/libvirglrenderer-1.dll`
- `host-encoder.exe` → `host-encoder.exe` in the kit root
- Keep `virglrenderer-COPYING` alongside the kit's notices. The modified DLL uses [cmspam/winq-emu-virglrenderer](https://github.com/cmspam/winq-emu-virglrenderer/tree/e80354b8f5a0dedc62374b905a181874682659cc), the WINQ v1.0.0 runtime patches and this directory’s bridge. Retain the sources and patches with your build records. These instructions are for local use, not a binary redistribution package.

```powershell
.\aperture.exe run --vm . --host-encode --gpu-frames --demo
```

Check for `APV D3D11 texture ring`, `NVENC D3D11 H.264` and guest `texture=true`. Confirm decoded frame count, dimensions and motion at the receiver; the nominal NVENC rate alone is not throughput. If the bridge fails, restart the affected session with a fresh epoch (or restart the VM in single-session mode). To go back to raw TCP use the original kit and helper without `--gpu-frames`.

## Protocol and limits

The CLI starts the helper first. Its stdin token authenticates the loopback connection, independently of a fresh `APERTURE_BRIDGE_KEY` (64 lowercase hex characters) supplied to both host processes and via bytes 133–196 of the guest auth disk. The guest compositor marks its drawn framebuffer with `APV1:<bridge key>:<16 lowercase hex generation>` and flushes. Treat marker traces, environment, disk and logs as private. This is not a security boundary against an untrusted guest or processes running as the same Windows user.

The DLL consumes those markers before VirGL debug logging. Each active lane uses a WGL interop target owned by its VirGL sub-context and two named D3D11 textures with keyed mutexes. Compared with four textures, this saves two RGBA surfaces (63.3 MiB at 3840×2160) per active lane before driver overhead, at the cost of less tolerance for a lagging reader. The shared memory mapping contains only generation and resize metadata. The helper keeps the mapping handle open for the entire process so QEMU can find it by name. APG1 requests are five big-endian u32 values (even width, even height, fps, kbps, force IDR), followed by a big-endian u64 generation. The response is a big-endian u32 length and Annex B H.264. Source dimensions 2–4096 are cropped on the right and bottom to even sizes by `CopySubresourceRegion`.

A resize invalidates all old generations and creates fresh texture names. A slow reader rechecks generation and resize instance under the mutex; zero response length means a dropped or evicted frame, not permission to substitute a newer one. A connection reset closes the reader's texture references but does not erase the producer's latest static frame. Reusing an old frame after two newer publications or a resize requires a redraw. Do not mix the two-texture DLL with a four-texture helper: the mapping layout and name have changed.

## Reusing lanes

Start one helper per lane **before** QEMU. Give each helper its own `APERTURE_BRIDGE_KEY`, stdin encoder secret and loopback port. Pass the corresponding bridge keys to QEMU as `APERTURE_BRIDGE_KEY`, `APERTURE_BRIDGE_KEY_2` and `APERTURE_BRIDGE_KEY_3`. Keep helpers alive across restarts of their guest sessions; each accepts one authenticated connection at a time and resets NVENC on disconnect. Stop the previous runner before replacing it. This is not a multiplexer for simultaneous tabs on one lane.

The high byte of the generation is the guest's `APERTURE_BRIDGE_EPOCH` (0 by default). For each replacement, use a strictly greater epoch on that lane (0–15; recycle the VM before exhausting this range). The DLL ignores late non-increasing markers, invalidates the lane's ring on epoch change and keeps texture instance numbers increasing across restarts. When VirGL destroys a sub-context, it unregisters the interop target while the context is current and releases the lane's textures only if that context still owns them. The helper waits for the full requested generation and rejects frames from older epochs. Other lanes keep their own rings and encoders.
