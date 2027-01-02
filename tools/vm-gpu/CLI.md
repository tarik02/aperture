# Sessions in a local GPU VM

Experimental. `aperture run --vm` starts one Linux VM with one [executor](../../CONTEXT.md) in it. The host GPU draws its sessions and, where supported, encodes their video. Windows x64 needs WHPX and encodes with NVENC or Media Foundation. Apple Silicon needs macOS 27 or later.

```sh
aperture run --vm                # one session, opened in your browser
aperture run --vm --vm-serve     # serve the executor
aperture run --vm --vm-files DIR # use local VM files
```

No public release has VM files yet. [Build a private release](README.md#build-a-private-release) and set `APERTURE_VM_RELEASES` to its trusted base URL first, or pass `--vm-files DIR`. Plain `--gpu` always uses a container GPU, as before.

| Option | |
| --- | --- |
| `--vm` | Run in a local GPU VM (Windows x64 and Apple Silicon) |
| `--vm-files DIR` | Use local VM files from this directory. Runs programs from there: use only a directory you trust |
| `--vm-memory MIB` | VM memory in MiB (default: 2048, or 3072 with `--vm-serve`) |
| `--vm-cpus N` | VM virtual CPUs (default: 2, or 4 with `--vm-serve` on Windows) |
| `--vm-serve` | Serve the executor instead of starting one session |
| `--no-open` | Print the workbench URL with its token without opening a browser |

The browser is always Chromium, and its profile is temporary. Container, tunnel, engine and profile options do not go with a VM.

## Several sessions

`--vm-serve` starts no session. Once the executor answers, it prints one line of JSON:

```json
{"url":"http://127.0.0.1:29768","token":"…"}
```

Create, list, suspend and delete sessions with the executor's [Connect API](../../proto/aperture/executor/v1/executor.proto), with the token as `Authorization: Bearer`. Each session's workbench is at `/sessions/<id>/`. The VM runs until the program's input closes, or until Ctrl+C.

The line holds a credential that opens every session, so the program refuses to print it to a terminal. Start it from the program that uses it, over private pipes, and do not log its output.

Sessions share the VM's kernel, GPU, user and network, so they are for one trusted owner. Each has a control group of its own. Unless its `limits` say otherwise it may use 2 GiB of memory, 1 GiB of swap, which is compressed memory, and 1024 tasks. The session of a plain `aperture run` may use all of the VM's memory.

## Lifetime and files

Everything in the VM is temporary: nothing of a session outlives it. Ctrl+C stops QEMU and the encoder. They also end when the program is killed.

Each run has a private directory below `aperture/gpu/runs` in the user's cache directory, with the VM's credentials and `guest.log`. It is removed when the run ends, or by the next run if the program was killed. When a VM fails, the error has the end of the guest's log.

The executor is served on the host's loopback alone: port 29768 on Windows and 39785 on a Mac, or a free one if that is taken. The VM has network access. No host directory is shared with it.

## Memory

The VM's memory is fixed. The host gives it out as the guest touches it. On Windows, and on a Mac with the [optional QEMU build](macos-qemu/README.md#return-free-pages-to-macos), the guest reports the pages it frees and the host takes them back. After the last session ends, the guest drops its page cache as well.

## Installed files

The first run downloads the release's `SHA256SUMS` and five archives into `aperture/gpu` in the user's cache directory, and checks each. A release that is installed starts offline. An upgrade downloads only the archives that changed.

| Archive | Contents |
| --- | --- |
| `host` | QEMU, the GPU bridge and the encoder |
| `boot` | Linux kernel and initramfs |
| `session` | Chromium, fonts, sandbox, media tools and libraries |
| `mesa` | The guest's graphics drivers |
| `runner` | Executor and runner |

Stop all VMs before you remove that directory.

## Local kit

A kit is the unpacked `host` archive with `kernel`, `initrd`, `session.sqfs`, `mesa.sqfs` and, where the session disk has no executor, `runner.sqfs`. All are from one checkout. Keep relative symlinks when you move a Mac kit, and keep the directory private.

On Windows a kit without `host-encoder.exe` has no bridge, and the guest encodes.
