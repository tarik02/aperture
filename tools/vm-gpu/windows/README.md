# Windows x64 GPU kit (WHPX, no WSL)

**Opt in only for trusted workloads.** Use a private, local Windows directory with restricted ACLs. The [VM CLI](../CLI.md) executes programs from that directory, including a third-party QEMU build. The VM has network access; do not expose the port, use real profiles or share credentials and logs. No host filesystems are shared. Chromium and the runner run in Linux; the Windows browser only displays Workbench.

Use Windows 11 x64 with hardware virtualization and Windows Hypervisor Platform enabled. The VM uses 4 GiB RAM. For GPU frame transport and encoding, use one NVIDIA GPU with WGL_NV_DX_interop2, D3D11.1 and NVENC API 13. Build all components from the **same checkout**. These scripts do not install or update a running kit.

## Guest on x86_64 Linux

Use a clean checkout, Nix with flakes and a fresh scratch directory on a Linux filesystem. The commands below assume Debian trixie amd64 with Bash, GNU coreutils, findutils, grep, awk, kmod, xz-utils, cpio, gzip, squashfs-tools, skopeo and umoci installed. Start at the repository root:

```bash
set -euo pipefail
src=$PWD/tools/vm-gpu/windows
work=$(mktemp -d)
nix build .#container --out-link "$work/stream-session"
cd "$work"

./stream-session > session.tar
skopeo copy docker-archive:session.tar oci:image:session
umoci unpack --rootless --image image:session bundle
mv bundle/rootfs root

nix copy --from https://cache.nixos.org --to "local?root=$PWD/stack" \
  /nix/store/1q1p6fz6s8988rgymvxx5m4hsimwz4hc-mesa-26.3.3

apt download busybox-static linux-image-6.12.117+deb13-amd64
for deb in *.deb; do dpkg-deb -x "$deb" tools; done
bash "$src/package.sh"
sha256sum --check guest.sha256
```

Build the image from this checkout so the runner, compositor, Workbench, Nix wrapper and runtime libraries match. Use a Debian snapshot if the kernel package has rotated out; the packer expects one kernel and its matching xz-compressed modules.

For runner-only updates, build `nix build .#aperture-unwrapped` from the repository root and pass the absolute path to `result/bin/aperture-runner` as the argument to `package.sh`. The initrd installs this binary in tmpfs at boot, leaving the wrapper intact. Only reuse a base image when it contains the exact Nix dependencies of the new binary. The original run used `ghcr.io/tarik02/aperture-session@sha256:08f104a0feb2b07f09c697ed7e8b3fa114d2ae968a1f82611c7198d5dd5014bc` (amd64 `1.0.0-beta.22`) with a replacement runner; that stock image alone cannot send GPU generations.

The second read-only disk supplies Mesa 26.3.3 with VirGL, which the image's slim Mesa lacks. Use the signed closure above, not the build machine's graphics drivers. The guest uses `VIRGL_DEBUG=nocoherent` for pixel transfer and `switch_root` so bubblewrap can create its user namespace.

## Assemble and start

1. On Windows, build the CLI from the repository root with stable Rust, the x64 MSVC build tools and Windows SDK:

   ```powershell
   cargo build --locked --release --package aperture-cli --target x86_64-pc-windows-msvc
   ```

   Copy `target\x86_64-pc-windows-msvc\release\aperture.exe` into the private directory, along with `kernel`, `initrd`, `session.sqfs`, `mesa.sqfs` and `guest.sha256` from the Linux scratch directory.
2. Download [WINQ-EMU alpha10 portable](https://github.com/omacom/try-omarchy-windows/releases/download/v1.0.0/winq-emu-alpha10-portable.zip) from `omacom/try-omarchy-windows` v1.0.0. Check `Get-FileHash -Algorithm SHA256` against `c8207fc496b50cfeebd8eaa242d09672fe4e0436f7a5af9f619443eb1d5710cc` **before** extracting. Keep the archive's README, licenses, provenance, DLLs and firmware together. The kit should now contain `bin/qemu-system-x86_64.exe` and `bin/share`. The CLI uses hidden SDL GL; this build crashed with EGL headless.
3. For host encoding, [build and install the matching VirGL DLL and helper](../winq4/README.md) together. In the kit directory run:

   ```powershell
   .\aperture.exe run --vm . --host-encode --gpu-frames --demo
   ```

   The optional `start-gpu.cmd` runs that command from the kit. For guest-only encoding, keep the original WINQ runtime and omit both encoder flags. In the guest demo, click **Shift palette** to check input and look for the hardware renderer rather than SwiftShader. Stop with Ctrl+C; see [CLI usage and cleanup](../CLI.md).
