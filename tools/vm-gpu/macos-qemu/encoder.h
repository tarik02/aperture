#pragma once
#include "protocol.h"
#include <CoreVideo/CoreVideo.h>

// One VideoToolbox session, for one connection. It has up to OUTSTANDING frames at once.
typedef struct Encoder Encoder;

// Each frame that is done writes a byte to `wake`. NULL when the hardware has no session to
// spare.
Encoder *encoder_open(const Settings *settings, int wake);
void encoder_close(Encoder *encoder);

bool encoder_submit(Encoder *encoder, CVPixelBufferRef surface, bool keyframe);

// The oldest frame as Annex B, until the next is taken. False when it was not encoded.
bool encoder_take(Encoder *encoder, const unsigned char **data, uint32_t *length, bool *keyframe);

// BGRA to BT.709 NV12 on the GPU.
int apv_convert(CVPixelBufferRef from, CVPixelBufferRef to);
