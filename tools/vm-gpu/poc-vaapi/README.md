# Proof of concept: VA-API over VirGL in place of the texture bridge

**Recommendation: keep the bridge.** VA-API over VirGL works and its pictures are right, on Linux, macOS and Windows. On Windows, which decides, it is 7 to 17 % slower than the bridge of `feat/gpu-vm-next` and disturbs a neighbouring session more. It also needs patches to Mesa in the guest and to virglrenderer on the host, which Aperture would have to carry. Look again once those are upstream.

Measured on 2027-01-02 on Windows with an RTX 5070 Ti. Frames a second in total, medians of three rounds:

| | VA-API, asynchronous | The bridge beside it | VA-API, synchronous as upstream | The bridge beside it |
| --- | ---: | ---: | ---: | ---: |
| 1 × 1080p | 256 | 274 | 185 | 290 |
| 1 × 4K | 95 | 114 | 75 | 95 |
| 3 × 4K | 367 | 395 | 152 | 357 |
| A session that only draws, beside 1 × 4K: p95 of a frame | 5.8 ms | 2.1 ms | 8.8 ms | 3.0 ms |
| Submitting one picture holds VirGL's thread | 0.24 ms | 0.26 ms | 5 to 9 ms | 0.3 ms |

How far these go:

- The program is `linux/bench.c`, not a session of Aperture. It has one picture on its way at a time. Aperture allows the bridge two, so the bridge's lead may be larger.
- Both paths took turns in one VM. The owner's Unity used 1 to 3 cores meanwhile, so compare only columns that stand side by side. The bridge is that of commit 64510e74.
- The asynchronous figures are with a fence timeline for each process, which takes a third patch to Mesa.
- The time on VirGL's thread leaves out the guest's conversion to NV12, which that thread also runs.
- The synchronous figures are from before each encoder had a D3D11 device of its own. On one common device, three asynchronous encoders held VirGL's thread for 3.6 ms a picture, since NVENC keeps the device's lock while it works.

## Not proven

- **Whether the separate timelines are needed on Windows.** The run without them never took place.
- **Why the bitrates differ.** At the same quantizers VA-API's 4K stream has 92 Mbit/s and the bridge's 114. The quality was not compared.
- **The new bridge on the M6.** All comparisons there are with the old one, and from before the lifetime fix below.
- **Why pictures repeat at 4K.** In Aperture's own session on the M6, 5 to 9 % of VA-API's pictures repeat the one before. The bridge's do not.

## For a second look

1. Mesa and virglrenderer have taken the three fixes in [upstream](upstream/README.md). Nobody has sent them yet.
2. virglrenderer can encode without its thread waiting, has encoders for VideoToolbox and NVENC, and takes VA drivers that are not Mesa's. All of that is a prototype here.
3. Mesa gives each context its own fence timeline, if the run without them shows that it matters.
4. Then measure again with Aperture's own session, and begin with the four points above.

## How it works

Aperture's unmodified runner, in a Linux guest without the private bridge, finds `vah264enc` by itself and gives it the compositor's DMA-BUF (`input=Gpu { layout: 0 }`). The host encodes the texture with VideoToolbox, NVENC or Intel's VA-API. No stock combination got a picture through.

## What had to be patched

| Where | What is wrong | Without the patch |
| --- | --- | --- |
| Guest Mesa 26.2.5 and 26.3.3 (`linux/mesa-guest.patch`) | The fragment-shader compositor reads `csc_matrix`, but RGB→YUV fills only `rgb2yuv` | `vapostproc` gives black or green |
| The same | It binds its constants as a buffer to slot 0, which virglrenderer takes inline only | The same |
| virglrenderer, all three used here | `SAMP[0].wwww` of that compositor becomes invalid GLSL | Every later draw of the context is dropped |
| virglrenderer 1.3.0 and the Mac's fork | Profile numbers are an enum sent raw, and Mesa has since removed two entries. The Windows fork has the new ones | Profiles are off by two, no constrained baseline |
| virglrenderer on Linux | Refuses VA drivers that are not Mesa's; passes no modifier, rate control or headers | No encoder on Intel |
| virglrenderer on macOS | Has no video backend | `virgl_video_vt.c`, about 400 lines |
| virglrenderer on Windows | The fork encodes by Media Foundation, and copies every picture through the CPU | `virgl_video_nvenc.c`, about 800 lines |
| QEMU on Linux and macOS | Never asks for video. The Windows one does | A preloaded shim, or a variable |
| virglrenderer, all | Waits for the encoder on the one thread that runs all GL commands | See below |
| virglrenderer and Mesa's winsys | All contexts share one timeline of fences, so one's fence waits for another's encode | See below |

Set `POC_VIDEO_ASYNC=1` on the host to wait for the encoder on other threads, and `POC_VIRGL_TIMELINE=1` in the guest for a timeline of its own in each process. Both are off without the variables.

## Measured on the M6 and on Intel

`linux/bench.c` draws numbered frames with GLES and encodes them with the runner's own pipeline, one in and one out. `check.py` reads the numbers back from every decoded picture. Constant-quality streams were right in every picture, in all modes. Under a low bitrate Intel's encoder repeats pictures, also on the host itself.

Frames per second in total, medians of three runs of 6 s:

| Apple M6 | Synchronous, as upstream | Asynchronous | and own timelines |
| --- | ---: | ---: | ---: |
| 1 × 4K | 54 | 54 | 54 |
| 2 × 4K | 57 | 59 | 100 |
| 3 × 4K | 62 | 87 | **101** |
| 3 × 1080p at 60 | 170 | 174 | 180 |
| A session that only draws, beside 1 × 4K: p95 of a frame | 16 ms | 15 ms | 2.5 ms |

VideoToolbox alone, without a VM, gives 101 at 4K. The last column is of the final renderer (`results/macos-final.jsonl`), the others of the one before it, which still submitted on VirGL's thread (`results/macos-first.jsonl`).

| Intel UHD 770 | Host, no VM | Synchronous | Asynchronous | and own timelines |
| --- | ---: | ---: | ---: | ---: |
| 1 × 1080p | 115 | 117 | 105 | 86 |
| 1 × 4K | 39 | 43 | 29 | 39 |
| 3 × 1080p at 60 | 180 | 142 | 163 | 160 |
| 3 × 4K | 148 | 51 | 46 | 46 |
| Draws only, beside 1 × 4K: p95 | 1.6 ms | 29 ms | 14 ms | 4.9 ms |

nimbus had other work (load 4 to 37), so differences of 20 % mean nothing there. Three 4K streams stay far behind the host although VirGL's thread is at 15 % of a core: probably the iGPU's 3D engine, which converts and copies in the guest's way, where the host uses a fixed unit. Not proven.

**One picture holds VirGL's thread** for 10 to 15 ms on Intel and 5 to 11 ms on the M6 when synchronous, and for about 0.5 and 1 ms when not. That thread is QEMU's main loop.

**No pixels pass through memory.** The renderer counts all transfers between guest and host. Of a 1080p session in a steady state on the M6: 0 bytes of pixels up, 0 down, about 12 KB of buffers up a picture. On Windows none came down either. What went up there came in whole multiples of 1280 × 800 × 4 bytes, the size of the guest's text console. Chromium's own uploads are on top when a page has some.

Aperture's own session on the M6, its WebGL demo, alternating with the bridge on the same kit. Unique pictures a second, as decoded:

| | VA-API | Bridge |
| --- | --- | --- |
| 1080p, three runs | 60.1, 60.1, 59.8 | 60.0, 58.4, 59.8 |
| 4K, three runs | 37.6, 36.6, 37.6 | 38.6, 38.2, 39.1 |
| 3 × 4K in one pool, in total, six runs | 37.5, 39.3, 47.3, 45.4, 46.2, 40.5 | 33.1, 42.1, 37.5, 35.6, 35.2, 37.0 |

The Mac was in use (Xcode, a video stream), so the pool's figures are below those of earlier days; only the comparison counts. At 4K 5 to 9 % of VA-API's pictures repeat the one before, which the bridge's do not.

Forced keyframes: all that were asked for came. Bitrate changes in a running stream: 40.7 → 15.2 and 14.7 → 39.5 Mbit/s on the M6, 9.7 → 2.2 on Intel, 18.7 → 7.1 on Windows. Constrained baseline, no B-frames. Sixteen encoders at 1080p ran at once on Intel, six on the M6; no limit was found.

## Open before it is more than this

- **Linux still has the unsafe asynchronous path.** It keeps pointers to the guest's memory while it encodes, so a guest that frees the buffer meanwhile makes the host write into freed memory. On macOS and Windows the encoder writes into memory of its own, and VirGL's thread copies it over after it has looked the guest's buffer up again (`vrend_video_async.h`). On Linux QEMU another thread retires the fences, which this does not cover.
  Tested on the M6 with `macos/killed.sh`: 120 encoders at 4K were killed at work, 83 of them with pictures on their way, and in 4 cases the buffer was gone when its picture was there. QEMU went on, and the stream after that was right in all 360 pictures. On Windows `run.py … killed` did the same with 60 encoders, twice (`results/windows-proof.txt`). The Mac's figures above are from before this change.
- H.264 constrained baseline alone. Other profiles get wrong headers on Intel.
- VideoToolbox has no constant quantizer; the average bitrate of Aperture's bridge stands in.
- The colour matrix is marked as BT.709 whatever the guest converted with. Small windows were not checked.
- The patches are upstream's to take; until then each is ours to carry. Those for the three bugs of Mesa and the shader translator are ready in [upstream](upstream/README.md).

## Run it

**Linux, Intel:** copy `linux/`, `measure.py` and `check.py` into one folder, make a key with `ssh-keygen -f key`, put `key.pub` beside `flake.nix`, then `nix build path:.#vm path:.#shim path:.#host-tools path:.#ihd path:.#renderer` (in that order, as `run.sh` goes by the numbers of the results). `./run.sh start`, `./run.sh ssh 'vaapi-bench -n 300 -k 60'`, `./measure.py out.jsonl`, `./run.sh stop`. `summarize.py` makes the table.

**macOS:**

1. Copy a kit that can be moved (`otool -L` of its QEMU names `@loader_path`, or the copy loads the renderer of the original), and run `macos/build-renderer.sh` on the copy.
2. Make the disk with `macos/guest-disk.sh` and the initrd with `initrd.py` on Linux. Put `arm.ext4`, `initrd`, `kernel`, `key`, `vm.sh` and `runner.sh` beside `kit/`.
3. `./vm.sh start`, unpack `linux/` into `/root/src` of the guest and `macos/env.sh` into `/root`, and there `nix build path:.#mesa path:.#guest-tools -o /root/result`.
4. `./measure.py out.jsonl`, or for Aperture's own session `./runner.sh prepare KIT`, `./vm.sh stop`, and `POC_ENV=POC_VIDEO_ASYNC=1 TIMELINE=1 ./runner.sh start`.

**Windows:** the guest's planes go through `WGL_NV_DX_interop2` into D3D11 textures, two draws join them to NV12, and NVENC encodes that. The same library has the texture bridge of `feat/gpu-vm-next`, so that both take turns in one VM.

1. `windows/build.sh NEXT OUT` on Linux, with a checkout of that branch. Put the library into `bin/` of the Windows kit and `host-encoder.exe` beside it.
2. `windows/guest-disk.sh KEY.pub linux/` on Linux, and `initrd.py squashfs` with the amd64 packages. Put `root.sqfs`, `initrd`, `kernel` and `key` into the kit.
3. `python run.py KIT out.jsonl sync 3`, then `async` and `timelines`. It ends QEMU from outside: a guest that powers itself off crashes QEMU in NVIDIA's driver. `proof` and `proof4k` have the guest check its streams with `check.py`. On a PC that others use, run it by `windows/step.ps1` under a guard, which is not in this repository.

NVENC takes RGBA as well, which would save the two draws. VA-API cannot hand it over as it is: GStreamer's `vah264enc` offered only NV12 on this driver, and the runner puts `vapostproc` before it, so the guest has converted the picture before the host sees it, as two textures (R8 and RG8). It would take a change in the guest.
