# GPU-backed Linux VMs

Chromium and Aperture run in a disposable Linux guest. The host provides the GPU and encodes video. See [CLI.md](CLI.md) for usage.

```text
build.py host     → QEMU + graphics bridge + encoder
build.py guest    → boot + session + Mesa + runner
                         ↓
aperture run --vm → guest/init → guest/start → aperture-executor → aperture-runner per session
```

| Area | Entry points |
| --- | --- |
| Release installer and VM launcher | [runtime.rs](../../crates/cli/src/run/runtime.rs) · [vm.rs](../../crates/cli/src/run/vm.rs) · [linux.rs](../../crates/cli/src/run/vm/linux.rs) |
| Windows host build and bridge | [windows_host.py](windows_host.py) · [winq4/README.md](winq4/README.md) |
| macOS host build and encoder | [macos-qemu/host.py](macos-qemu/host.py) |
| Guest kernel, Mesa, and SquashFS disks | [guest/boot.py](guest/boot.py) · [guest/mesa.py](guest/mesa.py) · [guest/image.py](guest/image.py) |
| Guest boot scripts | [guest/init](guest/init) · [guest/start](guest/start) |
| Host-to-guest config disk | [crates/vm/src/lib.rs](../../crates/vm/src/lib.rs) |

## Build a private release

Build all targets from the same checkout. [build.py](build.py) uses the Python 3.9+ standard library (the Windows cross-build also requires Python 3.12–3.14 for its pinned build tools). Target selection is automatic based on the builder host. Python is not required at runtime.

| Builder | Host target | Guest target |
| --- | --- | --- |
| x86_64 Linux | Windows x64 | Linux amd64 |
| Apple Silicon | macOS arm64 | — |
| arm64 Linux | — | Linux arm64 |

```sh
python3 tools/vm-gpu/build.py host --archive files
python3 tools/vm-gpu/build.py guest --archive files
```

Omit `--archive` to write an unpacked host kit or guest layer directories. See [.github/workflows/vm-host.yml](../../.github/workflows/vm-host.yml) and [.github/workflows/vm.yml](../../.github/workflows/vm.yml) for build dependencies.

The guest build combines the Chromium-only Nix closure, Mesa, and pinned Debian [boot packages](guest/packages.txt). To reuse the Mesa layer across builds, run `python3 tools/vm-gpu/build.py mesa DIR` once per architecture and point `APERTURE_VM_MESA_DIR` at that directory (keeping both `mesa.sqfs` and `complete-paths`). CI caches this layer by architecture and recipe hash.

Reuse unchanged archives **byte for byte** under the new versioned filename (`aperture-vm-<part>-<version>-<target>.tar.zst`) so digests remain identical and existing caches avoid re-downloading them.

Collect the archives under `files/v<VERSION>/`, regenerate `SHA256SUMS` with `sha256sum aperture-vm-*.tar.zst > SHA256SUMS`, and serve `files/` over HTTPS. Point `APERTURE_VM_RELEASES` at the base URL **without** the `v<VERSION>` suffix, and use an exact version (the CLI's version by default). Plain HTTP is accepted only on `127.0.0.1` for local testing. URLs must not contain credentials, queries, or fragments. Because a mirror serves executable code, use only a mirror you trust.

Keep kits private. CI verifies builds without publishing binaries; redistribution requires corresponding sources and license notices.

## Linux CI host

`crates/cli/src/run/vm/linux.rs` implements a minimal Linux KVM host backend so CI can boot and test the Linux guest image via `aperture run --vm --vm-files` (using `egl-headless` when a render node and QEMU GL display are available, or `-display none` otherwise). It is for CI and local guest testing; on Linux, use `aperture run` or `aperture run --gpu` directly.
