#pragma once
#include <stddef.h>
#include <stdint.h>

enum { LONGEST_SPS = 256 };

// VideoToolbox does not say in H.264 that it sends frames in the order they are shown in. A decoder
// then holds as many back as the level has room for: four at 1080p. This copies the SPS, without
// its start code, and says so in it. Gives the copy's length; an SPS that says something of the
// order already, or that cannot be read, is copied as it is. Zero for one that is too long.
size_t sps_in_order(const uint8_t *sps, size_t length, uint8_t into[LONGEST_SPS]);
