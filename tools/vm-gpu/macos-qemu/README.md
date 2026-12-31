# Apple Silicon QEMU kit

[CLI usage and cleanup](../CLI.md). This is an experimental kit for trusted local workloads. QEMU opens a Cocoa display for graphics; use Workbench for the session. The pinned QEMU crashed during virtio-gpu initialization with `egl-headless,gl=es`. Neither a system install nor a privileged service is required.

## GPU frames

Chromium and Aperture run in the Linux VM. Chromium uses ANGLE GLES and Wayland DMA-BUF, and Aperture composites via GLES. The private VirGL adapter routes multisample storage to ANGLE's multisample extension when available. Without it this stack reports zero samples and Chromium cannot create its GLES 3 context. The guest disables GPU rasterization to avoid missing text, **not** GPU composition or hardware WebGL. Check CDP for `webgl=enabled` and `gpu_compositing=enabled`.

The host blits the marked framebuffer into an IOSurface, waits for GL completion, then converts BGRA to BT.709 NV12 in Metal. Hardware VideoToolbox compresses the result. No CPU pixel mapping is needed for video. This still involves GPU copies and synchronization. Explicit screenshots and guest fallback can request CPU pixels.

## Rebuild the private kit

From the repository root on Apple Silicon, choose a **new**, short local path. Keep it in place: the Mach-O binaries and ICD contain absolute paths.

```sh
umask 077
kit="$HOME/Aperture-QEMU-GPU"
src=tools/vm-gpu/macos-qemu
python3 "$src/host.py" "$kit"
bash "$src/bridge.sh" "$kit" "$kit/bridge"
cargo build --locked --release -p aperture-cli
install -m 700 target/release/aperture "$kit/aperture"
install -m 700 "$src/start-gpu.command" "$kit/start-gpu.command"
```

Use Python 3, Xcode command line tools and Rust. `bottles.json` pins the [milesbuckton tap](https://github.com/milesbuckton/homebrew-qemu-virgl) and Homebrew dependencies. Mutable downloads must match the pinned digests. The scripts relocate and ad-hoc sign private copies, preserving the hypervisor entitlement. The bridge links only into the private QEMU renderer. Do not mix builds.

### Linux guest

Build the Linux arm64 session from the same checkout (see the [Linux packaging steps](../windows/README.md) for unpacking the Nix container; use an arm64 builder). Alternatively, for a runner-only update with matching Nix dependencies:

1. In an empty Linux scratch directory, unpack the `linux/arm64` image `ghcr.io/tarik02/aperture-session@sha256:11c8cd79a6e187a38fb37ff3abac11d56bee525577bf594c8e322aa4df5d76ed` (1.0.0-beta.22) into `root/`, preserving symlinks. `root/bin/aperture-runner` should point into `/nix/store`.
2. Extract Debian arm64 `busybox-static` (trixie) and `linux-base-7.3.8+deb13-arm64`, `linux-binary-7.3.8+deb13-arm64`, `linux-modules-7.3.8+deb13-arm64` (trixie-backports) with `dpkg-deb -x FILE.deb t7`. The host packaging tools are `kmod`, `xz`, `cpio`, `gzip`, `squashfs-tools`, Bash, GNU coreutils and findutils. This step works on x86_64. The pinned QEMU advertises `blob-alignment=on`: Venus needs Linux 7.2+ and Mesa 26.2.4+ to align guest allocations to the Mac's 16 KiB pages.
3. Fetch the signed guest graphics closure with `nix copy --from https://cache.nixos.org --to "local?root=$PWD/m2" /nix/store/wdx1npjfcx030xp7qn67xw4v92s40k18-mesa-26.2.5`. If using another machine, transfer `m2/nix/store` preserving symlinks. The packer includes only paths missing from `root/nix/store`.
4. From that scratch directory, run `bash /path/to/tools/vm-gpu/macos-qemu/guest.sh /path/to/compatible-linux-arm64-aperture-runner`. Copy `kernel`, `initrd`, `session.sqfs`, `mesa.sqfs`, and `guest.sha256` to the kit. The replacement binary (required for the pinned stock image) is installed in the ephemeral overlay, preserving the Nix wrapper. The first two disks are read-only; the CLI supplies the third disk and optional frame transport. No host filesystems are shared.

Run `./start-gpu.command` in the kit. Add `--no-open` for automation. Expect `texture=true` and `slots=2` in the guest log, and `APG2` and hardware VideoToolbox on stderr. The client chooses the viewport and frame rate.

## Alternative: shared CPU frames

Without the bridge, the compatible legacy path uses Vulkan/Venus/KosmicKrisp for WebGL, software Chromium composition, and Pixman for Aperture. It still reads pixels back. To use it, build the separate helper on the Mac and put it next to the CLI:

```sh
xcrun clang -O3 tools/vm-gpu/encode/{server,macos}.c -framework Accelerate \
  -framework CoreFoundation -framework CoreMedia -framework CoreVideo \
  -framework VideoToolbox -o host-encoder
```

From the kit, run `APERTURE_ENCODER_APM2=1 ./aperture run --vm . --host-encode --shared-frames --demo`. The virtual NVDIMM shares two 32 MiB slots; each slot is reusable only after the corresponding encoded response. This is not the GPU frame path.
