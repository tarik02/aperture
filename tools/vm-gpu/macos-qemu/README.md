# Apple Silicon QEMU host

[CLI usage](../CLI.md) · [Bridge protocol](../encode/README.md)

Builds a self-contained Apple Silicon (`arm64`) QEMU + VirGL + ANGLE + VideoToolbox kit from the pinned upstream sources in [`../sources.json`](../sources.json) and the small patches in [`../patches/`](../patches/). Requires **macOS 15.0 or later** at runtime with no Homebrew, Xcode or Python on the target machine.

## Layout and pieces

- `bin/qemu-system-aarch64`: QEMU 11.2.0 (`aarch64-softmmu`, HVF, VirGL, `egl-headless`, no Cocoa/audio/Venus/Neptune), signed with `com.apple.security.hypervisor`.
- `lib/libvirglrenderer.1.dylib`, `lib/libepoxy.0.dylib`, `lib/libEGL.dylib`, `lib/libGLESv2.dylib`, `lib/libglib-2.0.0.dylib`: VirGL on ANGLE's OpenGL (CGL) backend; static `pcre2`, `pixman`, `libfdt`, `libslirp`.
- `lib/libaperture-bridge.dylib`: loaded by `virgl_renderer_init` when `APERTURE_TEXTURE_KEY` is set, compiled separately from QEMU so bridge changes do not rebuild QEMU:
  - `capture.c`: registers `virgl_renderer_set_apv_callbacks`, blits marked framebuffers to IOSurfaces.
  - `rings.c`: per-source 2-slot IOSurface rings (up to 16 sources).
  - `metal.m`, `encoder.c`: Metal BGRA -> BT.709 NV12 conversion, Foundation activity assertion (prevents App Nap), hardware VideoToolbox H.264.
  - `header.c`, `header.h`: rewrites H.264 Baseline SPS VUI to set `max_num_reorder_frames=0` and BT.709.
  - `server.c`: serves APG3 over the inherited loopback socket (`APERTURE_HOST_ENCODER=fd:N`).

## Patches

| Project | Patch | Purpose |
| --- | --- | --- |
| `libslirp` | `0001-increase-listen-backlog.patch` | Hostfwd TCP backlog 1 -> 128 |
| `virglrenderer` | `0001-apv2-marker-hook.patch` | Intercept `APV2:` markers and invoke bridge callback |
| `virglrenderer` | `0002-angle-texture-multisample.patch` | Support `GL_ANGLE_texture_multisample` on GLES 3.0 |
| `virglrenderer` | `0003-macos-load-aperture-bridge.patch` | Load `@loader_path/libaperture-bridge.dylib` on macOS init |
| `qemu` | `0010-hvf-reclaim.patch` | Reclaim virtio-balloon reported free pages from HVF (`x-hvf-reclaim=on`) |
| `qemu` | `0011-macos-egl-headless.patch` | ANGLE EGL init without Cocoa and GLES 3 context for `egl-headless` |
| `qemu` | `0012-virtio-gpu-fence-poll-1ms.patch` | Poll VirGL fences every 1 ms instead of 10 ms |

## Building and testing

CI (`.github/workflows/vm-host.yml`) caches ANGLE and QEMU+deps separately and rebuilds only the bridge on bridge edits:

```sh
python3 tools/vm-gpu/build.py host ./host-macos
```

`APERTURE_VT_UNBOUNDED=1` selects VideoToolbox's unconstrained quality mode (default targets 20 Mbit/s at 4K, scaled by `area^0.75`). `APERTURE_HVF_STATS=1` logs cumulative remapped bytes in HVF reclaim.

Portable C tests for `header.c` and `protocol.h` run on Linux and macOS:

```sh
cc -std=c11 -O2 -Wall -Wextra -Werror -I tools/vm-gpu tools/vm-gpu/macos-qemu/header.c tools/vm-gpu/macos-qemu/test_header.c -lm -o test_header && ./test_header
```
