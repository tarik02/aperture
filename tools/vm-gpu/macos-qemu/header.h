#pragma once
#include <stddef.h>
#include <stdint.h>

// Writes a sequence parameter set that says that no frame is reordered. 0 when it is not one that
// this knows.
enum { HEADER_MOST = 128 };
size_t header_without_reordering(const uint8_t *sps, size_t length, uint8_t to[HEADER_MOST]);
