#pragma once
#include <CoreVideo/CoreVideo.h>
#include <stdint.h>

void apv_start(void);
void apv_publish(uint64_t generation, CVPixelBufferRef frame);
