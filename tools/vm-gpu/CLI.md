# Local GPU VM

Experimental. `aperture run --vm` runs a disposable Linux VM with one [executor](../../CONTEXT.md) inside. The host GPU renders sessions and, when supported, encodes video. Windows x64 requires WHPX and encodes with NVENC or Media Foundation. Apple Silicon requires macOS 27 or later.

```sh
aperture run --vm                # start one session and open it in the browser
aperture run --vm --vm-serve     # serve the executor instead of starting a session
aperture run --vm --vm-files DIR # run from a local directory instead of a release
```

Public releases do not include VM files yet. [Build a private release](README.md#build-a-private-release) and set `APERTURE_VM_RELEASES` to its trusted base URL, or pass `--vm-files DIR`. Plain `--gpu` always uses a container GPU.

| Option | Description |
| --- | --- |
| `--vm` | Run in a local GPU VM (Windows x64 and Apple Silicon) |
| `--vm-files DIR` | Use local VM files from `DIR` instead of downloading a release. Executes binaries from `DIR`: use only a directory you trust |
| `--vm-memory MIB` | VM RAM in MiB (default: 2048, or 3072 with `--vm-serve`) |
| `--vm-cpus N` | VM virtual CPUs (default: 2, or 4 with `--vm-serve` on Windows) |
| `--vm-serve` | Serve the executor instead of creating one session |
| `--no-open` | Print the workbench URL (including token) without opening a browser |

The VM always runs Chromium with a temporary profile and fixed features. Container, tunnel, engine, feature, and `--data` options cannot be combined with `--vm`.

## Multiple sessions

`--vm-serve` starts no initial session. Once the executor is ready, it prints one line of JSON to stdout:

```json
{"url":"http://127.0.0.1:29768","token":"…"}
```

Manage sessions through the executor's [Connect API](../../proto/aperture/executor/v1/executor.proto) using `Authorization: Bearer <token>`. Each session's workbench is served at `/sessions/<id>/`. The VM runs until stdin closes or Ctrl+C.

Because stdout carries a bearer token that grants access to all sessions, `--vm-serve` refuses to run when stdout is a terminal. Launch it from a parent process over private pipes and do not log its stdout.

Sessions share the VM kernel, GPU, user, and network, so use a VM only for one trusted owner. Each session runs in its own cgroup v2 directory with default limits of 2 GiB memory, 1 GiB compressed zram swap, and 1024 tasks unless overridden in `limits`. A single session created by plain `aperture run --vm` is allowed to use all VM memory.

## Lifecycle and files

All session state lives in guest memory and disappears when the VM stops. Ctrl+C stops QEMU and the host encoder; they also terminate if the CLI process is killed.

Each run creates a private directory under `aperture/gpu/runs` in the user cache directory containing `config.raw` (credentials) and `guest.log`. It is removed on normal exit, or swept by the next run if the previous process was killed. On VM startup failure, the error includes the tail of `guest.log`.

The executor is exposed on host loopback only (port 29768 on Windows, 39785 on macOS, or an ephemeral port if taken). The VM has outbound network access and shares no host directories.

## Memory

Guest RAM is fixed in size and allocated on demand by the host. When free page reporting is enabled, the guest returns freed pages to the host, and drops its page cache shortly after the last session exits.

## Installed releases

The first run downloads `SHA256SUMS` and five `.tar.zst` archives into `aperture/gpu` in the user cache directory, verifying every SHA-256 before unpacking. An installed release starts offline. Upgrades download only archives whose digest changed.

| Archive | Contents |
| --- | --- |
| `host` | QEMU, VirGL bridge, and host encoder |
| `boot` | Linux kernel and initramfs |
| `session` | Chromium, fonts, sandbox, media tools, and runtime libraries |
| `mesa` | Guest Mesa graphics drivers |
| `runner` | `aperture-executor` and `aperture-runner` |

Stop all running VMs before deleting the cache directory.

## Local VM directory

A local directory passed to `--vm-files` contains the unpacked `host` kit together with `kernel`, `initrd`, `session.sqfs`, `mesa.sqfs`, and (when separate from `session.sqfs`) `runner.sqfs`, or the layered directory layout produced by `tools/vm-gpu/build.py guest`. Build all layers from the same checkout. Preserve relative symlinks on macOS and keep the directory private.

On Windows, omitting `host-encoder.exe` disables host encoding and falls back to encoding inside the guest.
