#pragma once
#include <CoreVideo/CoreVideo.h>
#include <stdint.h>

void apv_start(void);
enum { APV_LANES = 3 };
int apv_lane(const char *marker_key);
void apv_publish(unsigned lane, uint64_t generation, CVPixelBufferRef frame);
void apv_trim(unsigned lane);
