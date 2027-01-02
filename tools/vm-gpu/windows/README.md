# Windows x64 VM host kit

Cross-built on Linux (`ubuntu-24.04`) with pinned `llvm-mingw` UCRT from upstream release tarballs — zero MSYS2 runtime packages and zero third-party QEMU zips.

## What is built

- **Shared pins (`tools/vm-gpu/sources.json`):** QEMU 11.2.0, virglrenderer 1.3.0, libslirp 4.9.10, libepoxy, pixman, pcre2, glib, proxy-libintl.
- **Windows-only pins (`tools/vm-gpu/windows/inputs.json`):** `llvm-mingw` toolchain, zlib 1.3.1, libffi 3.4.8, Khronos `EGL/eglplatform.h` + `KHR/khrplatform.h` (fixed commit), and FFmpeg `nvEncodeAPI.h`.
- **Patches (`tools/vm-gpu/patches/`):**
  - `libslirp/0001-increase-listen-backlog.patch`: backlog 128 on hostfwd TCP listeners (shared with macOS).
  - `virglrenderer/0001-apv2-marker-hook.patch`: `virgl_renderer_set_apv_callbacks` hook for `APV2:` framebuffer markers and context teardown (shared with macOS).
  - `virglrenderer/0002-win32-intel-buffer-uploads.patch` and `0003-win32-amd-ssbo-glsl430.patch`: Intel/AMD Windows GL driver workarounds.
  - `qemu/0001`–`0006`: WHPX free-page reclaim, Win32 socket handle mask fix, `FD_SETSIZE=4096` for slirp, UTF-8 runtime paths, WHPX 5 ms exit-loop cap + in-hypervisor unknown-MSR ignore, and 1 ms VirGL fence poll.
  - `qemu/0007-ui-wgl-headless-display.patch`: `-display wgl-headless` (hidden never-shown WGL window, no SDL2, no `SwapBuffers`, Win11 1 ms timer opt-out via `PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION`, and VirGL cleanup before WGL context teardown).
- **Bridge and encoder (`tools/vm-gpu/winq4/`, `tools/vm-gpu/encode/`):**
  - `winq4/producer.c` links into `libvirglrenderer-1.dll`, registers `apv_marker`/`apv_forget`, and copies marked VirGL framebuffers into keyed-mutex D3D11 shared textures via `WGL_NV_DX_interop2`.
  - `encode/` builds `host-encoder.exe` (APG3 TCP server: NVENC with Media Foundation fallback, `--port N` reattach for CLI restart recovery).

## Caching and verification

`.github/workflows/vm-host.yml` caches the QEMU base (`APERTURE_WIN_BASE_DIR`) separately from the bridge and encoder so changes to `winq4/` or `encode/` skip rebuilding QEMU. CI runs the APG3 protocol/malformed-input unit tests (`encode/test_apg3.c`, ASan+UBSan) and a Windows runner smoke check (`windows/check_kit.py`: `--version`, `-accel help`, `-display help`, and PE import verification).
