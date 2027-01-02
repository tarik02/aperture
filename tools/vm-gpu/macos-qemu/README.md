# Apple Silicon QEMU kit

[CLI usage and cleanup](../CLI.md). This is an experimental kit for trusted local workloads. Neither a system install nor a privileged service is required.

## GPU frames

Chromium and Aperture run in the Linux VM. Chromium uses ANGLE GLES and Wayland DMA-BUF, and Aperture composites via GLES. On the host VirGL draws with ANGLE, and a private library between the two is the [bridge and the encoder](../encode/README.md):

| | |
| --- | --- |
| `angle.c` | Routes multisample storage to ANGLE's extension. Without it this stack reports zero samples and Chromium cannot create its GLES 3 context. |
| `capture.c` | Blits a framebuffer the guest marked into an IOSurface, and waits for the GPU to finish it. |
| `rings.c` | Keeps the last two surfaces of each source, for up to 16 sources. |
| `metal.m`, `encoder.c` | Convert BGRA to BT.709 NV12 in Metal and compress it with hardware VideoToolbox. |
| `server.c` | Serves APG3, with a thread and a VideoToolbox session for each connection. |
| `window.m` | Keeps QEMU's window off the screen. |

No CPU pixel mapping is needed for video. It still involves GPU copies and synchronization, and capture runs on the thread that draws for every session.

The guest disables GPU rasterization to avoid missing text, **not** GPU composition or hardware WebGL. Check CDP for `webgl=enabled` and `gpu_compositing=enabled`.

The launcher passes QEMU, in its environment:

| Variable | |
| --- | --- |
| `APERTURE_TEXTURE_KEY`, `APERTURE_ENCODER_KEY` | The two keys, 64 lowercase hex characters each |
| `APERTURE_HOST_ENCODER=fd:N` | The inherited loopback socket to listen on |
| `APERTURE_PARENT=fd:N` | The read end of a pipe whose other end only the launcher has. QEMU ends when it closes, however the launcher ended |

A kept surface is 32 MiB at 3840×2160. Two are kept for each source, and up to two more are in use while several encoders read it. A source that nobody has read or drawn for 30 seconds is let go once a connection ends. An M6 gave about 30 VideoToolbox sessions of 1280×720 at once; GPU time and the render thread run out long before. Prefer 1080p for several viewers.

## No window

QEMU has OpenGL on macOS only with a Cocoa display, and crashed during virtio-gpu initialization with `egl-headless,gl=es`. The library therefore lets QEMU make its window and never lets it on screen: the methods that order a window to the front do nothing, and the process stays one without a Dock icon. It also tells macOS that its work is wanted, as App Nap would otherwise slow down a process that shows nothing. This works alike with the stock QEMU and the one built from source.

## Options

### Return free pages to macOS

For a **private, trusted** VM, opt in at build time on an Apple Silicon Mac with macOS 27 and full Xcode (including `xcrun tapi`):

```sh
APERTURE_BUILD_HVF_RECLAIM=1 python3 tools/vm-gpu/build.py host ./host-reclaim
```

Use this host with the matching guest boot layer (including `virtio_balloon`), disks and CLI from this tree. The builder checks the additional source and tool digests in `reclaim.json` and replaces only the GPU copy of QEMU. The CLI enables page reporting only where the kit contains the generated `hvf-reclaim-v1` marker. Do not copy the marker to other kits. Remove it before the next launch to disable reporting, or rebuild without the opt-in to restore stock QEMU. No global installation or runtime interposition is needed.

This is not balloon inflation. Linux temporarily sets aside free blocks and reports them through virtio. QEMU detaches each eligible range from HVF, replaces the anonymous backing with fresh zero-filled memory at the same address, then restores the HVF mapping **before** acknowledging the report.

The patch is specific to the pinned arm64 `virt` machine with fixed private RAM. Do not use with other machine layouts, migration, shared memory or untrusted guests. Failure to restore a detached mapping terminates the whole VM. The guest capacity and CLI target stay fixed; check QEMU physical footprint and RSS after closing a heavy session. For diagnostics `APERTURE_HVF_STATS=1` logs cumulative remapped bytes, which count reused pages repeatedly and are **not** bytes saved.

### Video quality

Full targets **20 Mbit/s at 3840×2160**. The average target scales with pixel count to the power of 0.75 (2.5–100 Mbit/s). This is not a hard cap. Low and Medium still use the runner's explicit budgets. Recordings can share the Full stream. For a higher fidelity, start the CLI with `APERTURE_VT_UNBOUNDED=1`; this selects VideoToolbox Quality 0.9 instead of an average target for Full.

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

   Omit `--runner PATH` only if the unpacked image already has a matching runner. The pinned stock image needs the replacement, installed in the ephemeral overlay to preserve the Nix wrapper. Copy `kernel`, `initrd`, `session.sqfs`, `mesa.sqfs`, and `guest.sha256` to the kit. No host filesystems are shared.

Run `./start-gpu.command` in the kit. Add `--no-open` for automation. With a session open, the guest's log says `encoding on the host`, and standard error `APG3 VideoToolbox H.264`. The client chooses the viewport and frame rate.
