# Video from the host's GPU

The guest draws its windows on the host's GPU, so the host can encode them without their pixels passing through the guest. The compositor marks what it has drawn, the graphics bridge in QEMU keeps a copy, and the runner asks an encoder on the host for it by name. [protocol.h](../protocol.h) has what both platforms share.

| | Windows | Apple Silicon |
| --- | --- | --- |
| Bridge | [winq4/producer.c](../winq4/producer.c), in the VirGL library | [macos-qemu/capture.c](../macos-qemu/capture.c), between VirGL and ANGLE |
| Textures | D3D11, shared with the encoder's process | IOSurface |
| Encoder | `host-encoder.exe`, from this directory | [macos-qemu/server.c](../macos-qemu/server.c), a part of QEMU |
| H.264 and H.265 | NVENC, else Media Foundation | VideoToolbox |

One encoder process or library serves the whole VM, whatever number of sessions runs in it.

## Marking a texture

With the framebuffer it drew still bound, the compositor inserts a GL debug marker (`GL_DEBUG_SOURCE_APPLICATION`, `GL_DEBUG_TYPE_MARKER`, ID 1) and flushes:

```text
APV2:<texture key, 64 hex>:<source, 16 hex>:<generation, 16 hex>
```

A source is a window for as long as somebody has it encoded on the host: a random number, and a new one the next time. Its generations count up from 1. Windows that nobody encodes on the host are not marked and cost nothing. The bridge takes every message that begins with `APV2:` out of the stream, so the key reaches no log.

The bridge keeps the last two textures of each source, for 16 sources. Sources share nothing, so windows neither evict each other's frames nor care about each other's size. One more source takes the place of the one unused for longest.

## Asking for a frame: APG4

TCP on the host's loopback. Integers are big-endian.

1. The client sends the encoder key, 64 bytes. A wrong one closes the connection.
2. The server answers `APG4`.
3. Each request is 40 bytes: u32 codec, 1 for H.264 and 2 for H.265, width, height, frames a second, kbit/s, and whether the frame is to be a keyframe; u64 source and generation. Width and height are even, from 2 to 4096; a texture with an odd last row or column loses it. Zero kbit/s is the best quality.
4. Each answer, in the order of the requests, is a u32 length and as many bytes in Annex B, BT.709: H.264 constrained baseline, or H.265 Main. Keyframes carry their parameter sets, which say that no frame is reordered: without that, Chrome's hardware decoder shows each one of H.264 several frames late. Length zero means that the texture was gone and nothing was encoded.

A connection is an encoder, and may have two requests waiting. Several connections may read one source at different qualities, and none evicts another. When the hardware has no encoder to spare, the connection closes after the handshake without an answer. A change of codec, size, rate or bitrate starts the encoder anew, with a keyframe.

A request may arrive before its texture, which comes by the GPU's queue: the server waits up to 250 ms for it. A keyframe asked for stays owed until one is sent, also when the texture that was to become it is gone.

## When it fails

The runner goes on with the guest's own encoder when the host's connection fails or eight textures in a row are missed, and tries the host again after 5 seconds, then after twice as long each time, up to 5 minutes. A missed texture of a window at rest is drawn and published again.

Recordings are encoded on the host like any other stream, and also read the window's pixels back: what an edit keeps is told by how much of the picture changed. Chromium reports the whole window as redrawn after every small change, so the damage it reports cannot tell a blinking caret from a new page.

## The Windows encoder

The launcher starts `host-encoder.exe` before QEMU, with the texture key in `APERTURE_TEXTURE_KEY` and the encoder key as the first 64 bytes of its standard input. It prints its port, and ends when that input does.

It encodes on the GPU that draws, which the bridge finds by asking GL for its adapter. NVENC is tried first. Media Foundation finds the hardware encoder of that adapter's own driver, which covers AMD and Intel, and NVIDIA once NVENC has no session to spare. A connection that gets neither closes.

The keys keep apart the VMs of one user. They are no boundary against an untrusted guest, nor against other programs of the same user.
