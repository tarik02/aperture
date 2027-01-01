# Apple Silicon QEMU kit

[CLI usage and cleanup](../CLI.md). This is an experimental kit for trusted local workloads. QEMU opens a Cocoa display for graphics; use Workbench for the session. The pinned QEMU crashed during virtio-gpu initialization with `egl-headless,gl=es`. Neither a system install nor a privileged service is required.

## GPU frames

Chromium and Aperture run in the Linux VM. Chromium uses ANGLE GLES and Wayland DMA-BUF, and Aperture composites via GLES. The private VirGL adapter routes multisample storage to ANGLE's multisample extension when available. Without it this stack reports zero samples and Chromium cannot create its GLES 3 context. The guest disables GPU rasterization to avoid missing text, **not** GPU composition or hardware WebGL. Check CDP for `webgl=enabled` and `gpu_compositing=enabled`.

The host blits the marked framebuffer into an IOSurface, waits for GL completion, then converts BGRA to BT.709 NV12 in Metal. Hardware VideoToolbox compresses the result. No CPU pixel mapping is needed for video. This still involves GPU copies and synchronization. Explicit screenshots and guest fallback can request CPU pixels.

### Sharing one VM

In `--vm-pool` mode one inherited loopback listener (`APERTURE_HOST_ENCODER=fd:N`) serves up to three APG2 lanes. Each lane pairs a distinct encoder key with its own GL marker key. The first pair uses `APERTURE_ENCODER_KEY` and `APERTURE_BRIDGE_KEY`; the others append `_2` and `_3`. A new authenticated connection replaces the previous stream on that lane only. Keep the runner and guest supervisor in sync: generation numbers must include the launch epoch to prevent reuse across restarts. The legacy single-session launcher still passes the listener on stdin.

Each lane keeps two recent BGRA captures (previously four), with an allocation threshold of three per resolution. At 3840×2160 that is about 63 MiB of retained captures before alignment, not the total graphics footprint. Disconnect discards the older capture and flushes spare buffers; the latest remains available for a static window. VideoToolbox sessions are independent, but GL submission, GPU time and VM memory are shared. Prefer 1080p for multiple simultaneous viewers. Sharing is for one trusted owner only.

### Return free pages to macOS

For a **private, trusted** pool, opt in at build time on an Apple Silicon Mac with macOS 27 and full Xcode (including `xcrun tapi`):

```sh
APERTURE_BUILD_HVF_RECLAIM=1 python3 tools/vm-gpu/build.py host ./host-reclaim
```

Use this host with the matching guest boot layer (including `virtio_balloon`), disks and CLI from this tree. The builder checks the additional source and tool digests in `reclaim.json` and replaces only the GPU copy of QEMU. The CLI enables page reporting only for pools whose kit contains the generated `hvf-reclaim-v1` marker. Do not copy the marker to other kits. Remove it before the next launch to disable reporting, or rebuild without the opt-in to restore stock QEMU. No global installation or runtime interposition is needed.

This is not balloon inflation. Linux temporarily sets aside free blocks and reports them through virtio. QEMU detaches each eligible range from HVF, replaces the anonymous backing with fresh zero-filled memory at the same address, then restores the HVF mapping **before** acknowledging the report. After the last slot exits and control goes quiet for a second, Linux also drops clean caches. The next start may need to reread the disks. A live slot keeps its cache.

The patch is specific to the pinned arm64 `virt` machine with fixed private RAM. Do not use with other machine layouts, migration, shared memory or untrusted guests. Failure to restore a detached mapping terminates the whole VM. The guest capacity and CLI target stay fixed; check QEMU physical footprint and RSS after closing a heavy session. For diagnostics `APERTURE_HVF_STATS=1` logs cumulative remapped bytes, which count reused pages repeatedly and are **not** bytes saved.

### Video quality

Full on the GPU path now targets **20 Mbit/s at 3840×2160**. The average target scales with pixel count to the power of 0.75 (2.5–100 Mbit/s). This is not a hard cap. Low and Medium still use the runner's explicit budgets. Recordings can share the Full stream. For the previous higher-fidelity setting, start the CLI with `APERTURE_VT_UNBOUNDED=1`; this selects VideoToolbox Quality 0.9 instead of an average target for Full.

On an M6, replaying the same 720 NV12 frames from the 4K WebGL demo at 60 fps gave:

| Setting | Actual Mbit/s | PSNR (dB) | SSIM |
| --- | ---: | ---: | ---: |
| Quality 0.9 | 106.18 | 56.71 | 0.99865 |
| 11.892 Mbit/s | 12.17 | 46.69 | 0.99067 |
| 16 Mbit/s | 16.34 | 48.29 | 0.99311 |
| 20 Mbit/s | 20.27 | 49.46 | 0.99447 |
| 25 Mbit/s | 23.50 | 50.31 | 0.99525 |

These are re-encodes against a **decoded** high-bitrate stream, not lossless browser pixels or a comparison with NVENC. The caption stayed legible, but the moving grid was softer at 20 than at Quality 0.9. Moving from 20 to 25 cost 16% more bytes for another 0.85 dB on this scene.

## Rebuild the private kit

**Runtime:** Apple Silicon with macOS 27 or later. No Homebrew, Xcode or Python is required. Move the entire kit together, preserving executable bits and relative symlinks. The CLI starts QEMU in the kit directory: VirGL starts `./render_server` there. The libraries use `@loader_path`, and `kosmic.json` names the driver relative to the manifest.

**Build:** use an Apple Silicon Mac with Python 3.9+ and Xcode command line tools. From the repository root, choose a **new** directory:

```sh
umask 077
kit="$HOME/Aperture-QEMU-GPU"
python3 tools/vm-gpu/build.py host "$kit"
```

The builder checks the SHA-256 of every archive against `bottles.json` before extraction. The [milesbuckton tap](https://github.com/milesbuckton/homebrew-qemu-virgl) publishes a mutable `latest` release only. If those files change, the build fails; review new binaries before changing pins. The builder ad-hoc signs private copies and verifies the hypervisor entitlement. It runs both QEMU binaries with `--version` only on macOS 27+, so older arm64 CI runners can package without launching QEMU.

Add the Linux guest files at the kit root. For a local standalone demo, also build the matching CLI with Rust:

```sh
cargo build --locked --release -p aperture-cli
install -m 700 target/release/aperture "$kit/aperture"
install -m 700 tools/vm-gpu/macos-qemu/start-gpu.command "$kit/start-gpu.command"
```

**Redistribution:** this private build retains the bottles' notices and receipts in `opt/`, and Aperture's license and adapter sources in `LICENSES/` and `provenance/`. It is not a complete source distribution. Before publishing, audit third-party notices and provide corresponding sources and build scripts for QEMU (GPLv2), other copyleft dependencies and the Linux guest.

### Linux guest

Build the Linux arm64 session from the same checkout (see the [Linux packaging steps](../windows/README.md) for unpacking the Nix container; use an arm64 builder). Alternatively, for a runner-only update with matching Nix dependencies:

1. In an empty Linux scratch directory, unpack the `linux/arm64` image `ghcr.io/tarik02/aperture-session@sha256:11c8cd79a6e187a38fb37ff3abac11d56bee525577bf594c8e322aa4df5d76ed` (1.0.0-beta.22) into `root/`, preserving symlinks. `root/bin/aperture-runner` should point into `/nix/store`.
2. Extract Debian arm64 `busybox-static` (trixie) and `linux-base-7.3.8+deb13-arm64`, `linux-binary-7.3.8+deb13-arm64`, `linux-modules-7.3.8+deb13-arm64` (trixie-backports) with `dpkg-deb -x FILE.deb packages`. The host packaging tools are Python 3.9+ with `lzma`, `kmod`, GNU `cpio`, `gzip`, `squashfs-tools` and GNU coreutils. This step works on x86_64. The pinned QEMU advertises `blob-alignment=on`: Venus needs Linux 7.2+ and Mesa 26.2.4+ to align guest allocations to the Mac's 16 KiB pages.
3. Fetch the signed guest graphics closure with `nix copy --from https://cache.nixos.org --to "local?root=$PWD/graphics" /nix/store/wdx1npjfcx030xp7qn67xw4v92s40k18-mesa-26.2.5`. If using another machine, transfer `graphics/nix/store` preserving symlinks. The packer includes only paths missing from `root/nix/store`.
4. From that scratch directory, run:

   ```sh
   python3 /path/to/tools/vm-gpu/build.py from-oci macos --runner /path/to/compatible-linux-arm64-aperture-runner
   ```

   Omit `--runner PATH` only if the unpacked image already has a matching runner. The pinned stock image needs the replacement, installed in the ephemeral overlay to preserve the Nix wrapper. Copy `kernel`, `initrd`, `session.sqfs`, `mesa.sqfs`, and `guest.sha256` to the kit. The first two disks are read-only; the CLI supplies the third disk and optional frame transport. No host filesystems are shared.

Run `./start-gpu.command` in the kit. Add `--no-open` for automation. Expect `texture=true` and `slots=2` in the guest log, and `APG2` and hardware VideoToolbox on stderr. The client chooses the viewport and frame rate.

## Alternative: shared CPU frames

Without the bridge, the compatible legacy path uses Vulkan/Venus/KosmicKrisp for WebGL, software Chromium composition, and Pixman for Aperture. It still reads pixels back. To use it, build the separate helper on the Mac and put it next to the CLI:

```sh
xcrun clang -O3 tools/vm-gpu/encode/{server,macos}.c -framework Accelerate \
  -framework CoreFoundation -framework CoreMedia -framework CoreVideo \
  -framework VideoToolbox -o host-encoder
```

From the kit, run `APERTURE_ENCODER_APM2=1 ./aperture run --vm . --host-encode --shared-frames --demo`. The virtual NVDIMM shares two 32 MiB slots; each slot is reusable only after the corresponding encoded response. This is not the GPU frame path.
