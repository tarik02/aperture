# Windows x64 GPU kit (WHPX, no WSL)

**Opt in only for trusted workloads.** Use a private, local Windows directory with restricted ACLs. The [VM CLI](../CLI.md) executes programs from that directory, including a third-party QEMU build. The VM has network access; do not expose the port, use real profiles or share credentials and logs. No host filesystems are shared. Chromium and the runner run in Linux; the Windows browser only displays Workbench.

Use Windows 11 x64 with hardware virtualization and Windows Hypervisor Platform enabled. Video is encoded on the host by the GPU that OpenGL runs on, when its driver has WGL_NV_DX_interop2 and a hardware H.264 encoder: [NVENC or any that Media Foundation knows](../encode/README.md). Elsewhere the guest encodes it. Build all components from the **same checkout**. These scripts do not install or update a running kit.

## Windows host on x86_64 Linux

For a **private build or CI check**, start at the repository root on Ubuntu 24.04 x64 with GNU tar, gzip, curl, unzip, patch, pkgconf, python3-venv, xz-utils and zstd installed:

```bash
python3 tools/vm-gpu/build.py host "$PWD/kit"
```

The destination must not exist. The script verifies and unpacks WINQ-EMU alpha10, cross-builds the [graphics bridge](../winq4/README.md) and the [encoder](../encode/README.md) with a temporary LLVM-MinGW UCRT toolchain and isolated Python environment (CPython 3.12–3.14), replaces `bin/libvirglrenderer-1.dll` and adds `host-encoder.exe` at the root. No guest files or CLI are included. Keep the whole directory together, including `bin/share`, `LICENSES`, `README.txt` and `provenance`. The upstream manifest describes **the original ZIP**; `provenance/aperture` records the replacement hashes, bridge sources, patches, build recipes and upstream source locations.

**Do not publish this kit as-is.** QEMU is GPLv2. Preserve notices and arrange equivalent access to the complete corresponding sources alongside any binary download. The [WINQ source ZIP](https://github.com/omacom/try-omarchy-windows/releases/download/v1.0.0/winq-emu-alpha10-source.zip) contains QEMU, firmware sources, VirGL and build recipes, but not the [MSYS2 DLL sources](https://repo.msys2.org/mingw/sources/). Check versions in `provenance/msys2-packages.txt`, include the required source packages and audit the guest separately. Links and hashes alone are not a source distribution.

## Guest on x86_64 Linux

Use a clean checkout, Nix with flakes and a fresh scratch directory on a Linux filesystem. The commands below assume Debian trixie amd64 with Bash, Python 3.9+, GNU coreutils, grep, kmod, xz-utils, cpio, gzip, squashfs-tools, skopeo and umoci installed. Start at the repository root:

```bash
set -euo pipefail
src=$PWD/tools/vm-gpu
work=$(mktemp -d)
nix build .#container --out-link "$work/stream-session"
cd "$work"

./stream-session > session.tar
skopeo copy docker-archive:session.tar oci:image:session
umoci unpack --rootless --image image:session bundle
mv bundle/rootfs root

nix copy --from https://cache.nixos.org --to "local?root=$PWD/graphics" \
  /nix/store/1q1p6fz6s8988rgymvxx5m4hsimwz4hc-mesa-26.3.3

apt download busybox-static linux-image-6.12.117+deb13-amd64
for deb in *.deb; do dpkg-deb -x "$deb" packages; done
python3 "$src/build.py" from-oci windows
sha256sum --check guest.sha256
```

Build the image from this checkout so the runner, compositor, Workbench, Nix wrapper and runtime libraries match. Use a Debian snapshot if the kernel package has rotated out; the packer expects one kernel and its matching xz-compressed modules.

For runner-only updates, build `nix build .#aperture-unwrapped` from the repository root and pass the absolute path to `result/bin/aperture-runner` with `--runner` on the `from-oci windows` command above. The initrd installs this binary in tmpfs at boot, leaving the wrapper intact. Only reuse a base image when it contains the exact Nix dependencies of the new binary. The original run used `ghcr.io/tarik02/aperture-session@sha256:08f104a0feb2b07f09c697ed7e8b3fa114d2ae968a1f82611c7198d5dd5014bc` (amd64 `1.0.0-beta.22`) with a replacement runner; that stock image alone cannot use the host's encoder.

The second read-only disk supplies Mesa 26.3.3 with VirGL, which the image's slim Mesa lacks. Use the signed closure above, not the build machine's graphics drivers. The guest uses `VIRGL_DEBUG=nocoherent` for pixel transfer and `switch_root` so bubblewrap can create its user namespace.

## Assemble and start

1. Copy the prepared host directory to Windows, or start with an empty private directory for manual assembly. On Windows, build the CLI from the repository root with stable Rust, the x64 MSVC build tools and Windows SDK:

   ```powershell
   cargo build --locked --release --package aperture-cli --target x86_64-pc-windows-msvc
   ```

   Copy `target\x86_64-pc-windows-msvc\release\aperture.exe` into the private directory, along with `kernel`, `initrd`, `session.sqfs`, `mesa.sqfs` and `guest.sha256` from the Linux scratch directory.
2. **Manual assembly only:** Download [WINQ-EMU alpha10 portable](https://github.com/omacom/try-omarchy-windows/releases/download/v1.0.0/winq-emu-alpha10-portable.zip) from `omacom/try-omarchy-windows` v1.0.0. Check `Get-FileHash -Algorithm SHA256` against `c8207fc496b50cfeebd8eaa242d09672fe4e0436f7a5af9f619443eb1d5710cc` **before** extracting. Keep the archive's README, licenses, provenance, DLLs and firmware together. The kit should now contain `bin/qemu-system-x86_64.exe` and `bin/share`. The CLI uses SDL with OpenGL, whose window [stays hidden](../winq4/README.md#no-window); this build crashed with EGL headless.
3. **Manual assembly only:** For host encoding, [build and install the matching VirGL library and encoder](../winq4/README.md) together.
4. In the kit directory run:

   ```powershell
   .\aperture.exe run --vm . --demo
   ```

   The optional `start-gpu.cmd` runs that command from the kit. For guest-only encoding, keep the original WINQ runtime. In the guest demo, click **Shift palette** to check input and look for the hardware renderer rather than SwiftShader. Stop with Ctrl+C; see [CLI usage and cleanup](../CLI.md).
