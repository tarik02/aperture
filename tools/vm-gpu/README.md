# GPU-backed Linux VMs

Chromium and Aperture run in a disposable Linux guest. The host supplies the GPU and encodes the video. For how to run it, see the [CLI guide](CLI.md).

```text
build.py host     → QEMU + graphics bridge + encoder
build.py guest    → boot + session + Mesa + runner
                         ↓
aperture run      → guest/init → guest/start → one executor → a runner per session
```

| To change… | Start here |
| --- | --- |
| What gets downloaded and launched | [Runtime installer](../../crates/cli/src/run/runtime.rs) · [VM launcher](../../crates/cli/src/run/vm.rs) · [Linux CI host](../../crates/cli/src/run/vm/linux.rs) |
| Windows graphics and encoders | [Host build](windows_host.py) · [VirGL bridge](winq4/README.md) |
| Apple graphics and VideoToolbox | [Host build](macos-qemu/host.py) · [Optional HVF build](macos-qemu/reclaim.py) |
| Linux kernel, drivers or disk contents | [Boot](guest/boot.py) · [Mesa](guest/mesa.py) · [Session and runner](guest/image.py) |
| What runs at boot | [Init](guest/init) · [Start](guest/start) |
| What the launcher tells the guest | [Configuration](../../crates/vm/src/lib.rs) |

## Build a private release

Build from the same checkout on each builder. [build.py](build.py) uses the Python 3.9+ standard library. The Windows cross-build also needs Python 3.12–3.14 for the pinned build tools. The builder chooses the target from the machine it runs on. Python is not needed to run a kit.

| Builder | Host | Guest |
| --- | --- | --- |
| x86_64 Linux | Windows x64 | Linux amd64 |
| Apple Silicon | macOS arm64 | — |
| arm64 Linux | — | Linux arm64 |

```sh
python3 tools/vm-gpu/build.py host --archive files
python3 tools/vm-gpu/build.py guest --archive files
```

Use the applicable command on each builder. Omit `--archive` to produce an unpacked kit or guest layers in a new directory. See the CI workflows for the [host](../../.github/workflows/vm-host.yml) and the [guest](../../.github/workflows/vm.yml) for dependencies.

The guest build combines the Chromium-only Nix closure, Mesa and the verified Debian [boot packages](guest/packages.txt). For repeated builds, run `python3 tools/vm-gpu/build.py mesa DIR` once per architecture and set `APERTURE_VM_MESA_DIR` to that trusted directory. Keep both `mesa.sqfs` and `complete-paths`. CI caches them by architecture and graphics recipe.

Reuse an unchanged archive **byte for byte** under its new filename (`aperture-vm-<part>-<version>-<target>.tar.zst`). Repacking the same files can change metadata and therefore the digest. For a runner-only change, keep the previous host, boot, session and Mesa archives after checking that the runtime dependencies and protocols still match.

Collect the archives under `files/v<VERSION>/`, **regenerate** `SHA256SUMS` there with `sha256sum aperture-vm-*.tar.zst > SHA256SUMS` and serve the `files/` directory over HTTPS. This is the same flat asset layout as GitHub Releases. Set `APERTURE_VM_RELEASES` to the trusted base URL **without** the version directory. Use an exact version (the CLI's version by default). For local verification only, HTTP on 127.0.0.1 is accepted. A mirror is a source of executable code; checksums from the same server cannot protect against a malicious mirror. No credentials in the URL.

Keep kits private. The CI workflow checks the archives but does not publish binaries. Redistribution requires the corresponding sources and notices.

## Linux CI host

`crates/cli/src/run/vm/linux.rs` provides a minimal KVM host backend so CI can boot and test the Linux guest image through `aperture run --vm --vm-files` (with `egl-headless` if a render node and QEMU GL display are available, or `-display none` otherwise). It is intended for CI and local guest testing; on Linux, use `aperture run` or `aperture run --gpu` directly.
