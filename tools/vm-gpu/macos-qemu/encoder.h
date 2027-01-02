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

// The oldest frame as Annex B, until the next is taken; of no length when the encoder dropped
// it. False when the encoder failed.
bool encoder_take(Encoder *encoder, const unsigned char **data, uint32_t *length, bool *keyframe);

// Writes a sequence parameter set that says that no frame is reordered. 0 when it is not one that
// this knows.
enum { HEADER_MOST = 128 };
size_t header_without_reordering(const uint8_t *sps, size_t length, uint8_t to[HEADER_MOST]);

// BGRA to BT.709 NV12 on the GPU.
int apv_convert(CVPixelBufferRef from, CVPixelBufferRef to);
