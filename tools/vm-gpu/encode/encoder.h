#pragma once
#include "textures.h"

// An access unit in Annex B, until the next is encoded.
typedef struct {
    const unsigned char *data;
    uint32_t length;
    // It has its parameter sets, too.
    bool keyframe;
} Packet;

typedef struct Encoder Encoder;

typedef struct {
    bool (*encode)(Encoder *encoder, bool keyframe, Packet *packet);
    void (*close)(Encoder *encoder);
} EncoderKind;

struct Encoder {
    const EncoderKind *kind;
};

// Preloads nvEncodeAPI64.dll once at startup so the first stream does not pay LoadLibrary latency.
void nvenc_preload(void);

// Each encodes what is in `input`, which is RGBA, and gives NULL where the adapter has no such
// encoder, or none to spare.
Encoder *nvenc_open(const Gpu *gpu, const Settings *settings, ID3D11Texture2D *input);
Encoder *media_foundation_open(const Gpu *gpu, const Settings *settings, ID3D11Texture2D *input);
