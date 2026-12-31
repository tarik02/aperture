# Experimental local QEMU sessions

## Download a matched runtime

On Windows x64 (WHPX, NVIDIA with NVENC API 13) or Apple Silicon (macOS 27 or later), use a CLI and release that include GPU runtime support:

```sh
aperture run --gpu
aperture run --gpu --demo --no-open
```

The first run downloads one release's `SHA256SUMS` and five archives. Each must match its SHA-256 before extraction. A fixed version starts offline after installation. Upgrading downloads the new manifest and only the archives whose digests are missing from the cache. `--runner-version nightly` resolves a version online. An older release without GPU assets will fail rather than start another engine or pull a container. Use `--container --gpu` to choose the older container path explicitly. On Linux, `--gpu` still uses a container.

**Distribution status:** No public VM assets are published by this workflow. The first users need a trusted private mirror (below) or a manual kit. Keep all components private until corresponding sources, licenses and notices are ready for distribution. Do not copy the temporary session files into release archives.

### What is reused

| Archive | Contents |
| --- | --- |
| `host` | QEMU, GPU bridge and hardware encoder |
| `boot` | Linux kernel and BusyBox initramfs |
| `session` | Chromium, fonts, sandbox, multimedia tools and shared libraries |
| `mesa` | Guest graphics drivers and dependencies |
| `runner` | Runner, browser shim, native host and their wrapper |

The VM and the `aperture-session` OCI image share the Nix builds of Chromium, the runner and its runtime tools. The VM uses read-only SquashFS disks instead of unpacking Linux OCI layers on Windows or macOS. Neither Docker nor an OCI layer cache is required. Existing OCI roots can also be used for manual kits (see below). A new run always gets a fresh writable overlay, not another browser's tabs, data or credentials.

You can start several sessions from the same kit or release. They share the read-only disk files, not a Linux kernel or browser. Each CLI starts a separate VM with its own guest RAM, filesystem cache, writable overlay, encoder connection, texture namespace and credentials. Budget RAM per session, even when the host caches the disk files. The first session tries the preferred loopback port listed below; if it is taken or has a leftover auth file the CLI selects a free port. Use the actual port from stdout.

GPU texture mode defaults to two virtual CPUs and 2048 MiB of guest RAM. For heavier sites, try `aperture run --gpu --vm-memory 4096 --vm-cpus 4`. These options also work with `--vm DIR`; the older shared-memory transport requires its fixed RAM layout. The RAM setting does not include host graphics or encoder allocations.

## Build a private release

From the same checkout and version on each builder, run:

| Asset | Builder | Command |
| --- | --- | --- |
| Windows host | x86_64 Linux | `bash tools/vm-gpu/archive.sh host files` |
| macOS host | Apple Silicon | `bash tools/vm-gpu/archive.sh host files` |
| Windows guest | x86_64 Linux | `bash tools/vm-gpu/archive.sh guest files` |
| macOS guest | arm64 Linux | `bash tools/vm-gpu/archive.sh guest files` |

See [.github/workflows/vm.yml](../../.github/workflows/vm.yml) for build dependencies. Hosts use the [Windows](windows/README.md) or [Mac](macos-qemu/README.md) scripts and zstd. Guests use the flake's Chromium-only runner closure, a signed Mesa closure and the Debian packages pinned in `guest-packages.txt`. The snapshot file IDs locate the packages; SHA-256 verifies them. Pin updates must be checked against the guest's kernel module list and the host's supported graphics features.

To cache graphics separately, run `bash tools/vm-gpu/mesa.sh /path/to/new-directory` once per guest architecture and set `APERTURE_VM_MESA_DIR` to that trusted directory for guest builds. Keep both `mesa.sqfs` and `complete-paths`. The script packages prebuilt Mesa and shared LLVM libraries without compiling either. CI keys this cache on architecture and the script, which includes the Nix pins. Without the variable the guest builder runs the script itself.

Reuse an unchanged archive **byte for byte** under its new filename (`aperture-vm-<part>-<version>-<target>.tar.zst`). Repacking the same files can change metadata and therefore the digest. For a runner-only change, keep the previous host, boot, session and Mesa archives after checking that the runtime dependencies and protocols still match.

Collect the archives under `files/v<VERSION>/`, **regenerate** `SHA256SUMS` there with `sha256sum aperture-vm-*.tar.zst > SHA256SUMS` and serve the `files/` directory over HTTPS. This is the same flat asset layout as GitHub Releases. Set `APERTURE_GPU_RELEASES` to the trusted base URL **without** the version directory. Use an exact version (the CLI's version by default). For local verification only, HTTP on 127.0.0.1 is accepted. A mirror is a source of executable code; checksums from the same server cannot protect against a malicious mirror. No credentials in the URL.

Under the user's cache directory (LocalAppData on Windows, ~/Library/Caches on macOS), `aperture/gpu/[mirror-hash/]<platform>/releases/v<VERSION>` holds the manifest. Each installed archive is in `objects/<sha256>/` below the same platform. The host object is QEMU's working directory; look there for session files and the guest log. A private mirror cannot seed the default release cache. Stop all sessions before removing the platform directory to clear the cache. Objects can belong to several releases. Do not reuse a version for a different build.

## Use a local kit

Use a CLI built from this tree. `--vm` executes programs from the directory you name; use only a trusted, private, owner-writable kit on a local disk. It neither downloads packages nor installs system services. The Windows build uses WHPX (no WSL), the Apple Silicon build HVF. Chromium and the runner run in a disposable Linux VM. Your desktop browser only displays Workbench.

```powershell
.\aperture.exe run --vm . --demo --host-encode --gpu-frames
```

```sh
./aperture run --vm . --demo --host-encode --gpu-frames
```

Run these commands from the kit directory. See [Windows prerequisites](windows/README.md) and [Apple Silicon prerequisites](macos-qemu/README.md).

Workbench normally fits the viewport to the available space. Neither launcher forces 4K. For benchmark measurements use one 3840×2160 viewport, H.264 frames, full quality and 60 fps. Count received access units after warmup and check a visible browser counter on decoded frames; the rate requested of the encoder is not a measurement.

- Apple Silicon: `--gpu-frames` selects the private `bridge/qemu-system-aarch64` with Metal and VideoToolbox. This needs the matching guest and does not use a separate helper.
- Windows: [the matched GPU bridge](winq4/README.md) uses `--gpu-frames` with `--host-encode`. This path sends texture generations, not raw pixels. It needs the matching VirGL DLL, helper and updated guest. Do not mix the TCP and GPU kits.
- Omit `--host-encode`, `--gpu-frames` and `--shared-frames` to use the guest's own video encoder. Host encoding needs a matching guest kernel/initrd and runner, not just a copy of the helper. An older image may ignore the request. Check the guest log for the encoder actually used.
- `--shared-frames` is optional, Apple Silicon only. It maps a fresh private 64 MiB `frames-PORT.raw` as a virtual NVDIMM shared between QEMU and the host encoder. With the matched APM2 guest and host enabled with `APERTURE_ENCODER_APM2=1`, two alternating 32 MiB slots allow another frame to be submitted while VideoToolbox compresses the previous one. This avoids sending frame payloads over TCP; it does **not** make GPU rendering and encoding zero-copy.
- `--demo` opens the kit's GPU demo at `http://127.0.0.2:8081/` inside the guest, in tab 2. The kit chooses the browser, features and networking. Container options, custom engines, persistent profiles and tunnel options cannot be combined with `--vm`.
- `--no-open` skips opening Workbench. Stdout shows only the loopback address, not the credential. For automation, read the first 64 bytes of `auth-PORT.raw` as the session bearer token while the CLI is running. Keep that file, Workbench URLs, logs and frame data private. Do not forward the port or use real profiles.
- Stop with Ctrl+C in the CLI terminal. It stops QEMU and the encoder and removes the private session files. A forced termination can leave files behind. Check that both processes are gone before deleting any stale `auth-PORT.raw` or `frames-PORT.raw`. Serial diagnostics remain in `guest-PORT.log`.

## Kit layout

Both platforms require `kernel`, `initrd`, `session.sqfs` and `mesa.sqfs`. The disks are read-only; a fresh 4096-byte third disk supplies 64 ASCII hex characters for the session, a five-digit host encoder port (`00000` when off) and a separate 64-character encoder key. GPU mode appends an independent 64-character texture namespace (offset 133). A split kit also attaches `runner.sqfs` as the fourth disk. The only forwarded port is guest TCP 7900 on the host's loopback.

| Host | Preferred port | QEMU and firmware | Optional encoder |
| --- | ---: | --- | --- |
| Windows x64 | 29768 | `bin/qemu-system-x86_64.exe`, `bin/share` | `host-encoder.exe` |
| Apple Silicon | 39785 | `opt/qemu-virgl/bin/qemu-system-aarch64`, `opt/qemu-virgl/share/qemu`, `opt/vulkan-loader/lib`, `kosmic.json` | `bridge/` for GPU, `host-encoder` for raw pixels |

Keep relative symlinks intact when moving a portable Mac kit. Older Mac kits contain absolute paths and must stay where they were built. Keep the Windows kit under a directory with private ACLs. The user of the CLI must be able to create files in the kit directory.

## Host encoder protocol

The runner connects to the host loopback listener via QEMU user networking and sends the 64-byte encoder key. The server serves one stream at a time. It replies with four bytes: APG1 (Windows texture), APG2 (Apple texture), APV1 (raw TCP), or APM1/APM2 (shared memory). The suffix is the maximum number of outstanding requests; replies are ordered.

Each request starts with five big-endian u32 values: even width, even height, fps, kbps (0 for full quality), force-IDR. APG adds a big-endian u64 generation corresponding to a marked VirGL render target. APV appends packed RGBA. APM writes the pixels to the mapping before sending the header. Each reply is a big-endian u32 length and an Annex B access unit; zero denotes a missed texture. After eight consecutive misses or a transport failure the runner falls back to local encoding. This private protocol does not change the viewer protocol.
