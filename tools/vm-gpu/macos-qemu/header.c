// VideoToolbox does not say that it reorders no frames, and a decoder that is not told may keep
// several back: Chrome's keeps six. So the last part of its sequence parameter set is written anew.
#include "header.h"
#include <stdbool.h>

typedef struct {
    uint8_t bytes[HEADER_MOST];
    unsigned at, end;
} Bits;

static unsigned take(Bits *from, unsigned count) {
    unsigned value = 0;
    for (; count; --count, ++from->at)
        value = value << 1 | (from->at < from->end ? from->bytes[from->at / 8] >> (7 - from->at % 8) & 1 : 0);
    return value;
}

static void put(Bits *to, unsigned value, unsigned count) {
    while (count-- && to->at < to->end) {
        to->bytes[to->at / 8] |= (value >> count & 1) << (7 - to->at % 8);
        ++to->at;
    }
}

// An Exp-Golomb code: as many zeros as there are digits after the first one of `value + 1`.
static void put_golomb(Bits *to, unsigned value) {
    unsigned digits = 0;
    while ((value + 1) >> (digits + 1))
        ++digits;
    put(to, value + 1, 2 * digits + 1);
}

static unsigned copy(Bits *from, Bits *to, unsigned count) {
    unsigned value = take(from, count);
    put(to, value, count);
    return value;
}

static unsigned copy_golomb(Bits *from, Bits *to) {
    unsigned digits = 0;
    while (digits < 15 && !take(from, 1))
        ++digits;
    unsigned value = (1u << digits | take(from, digits)) - 1;
    put_golomb(to, value);
    return value;
}

static void put_usability(Bits *to, unsigned references) {
    put(to, 1, 1); // vui_parameters_present_flag
    put(to, 0, 2); // neither an aspect ratio nor overscan
    put(to, 1, 1); // video_signal_type_present_flag
    put(to, 5, 3); // no format of old television
    put(to, 0, 1); // not the full range
    put(to, 1, 1); // colour_description_present_flag
    for (int i = 0; i < 3; ++i)
        put(to, 1, 8); // BT.709
    put(to, 0, 5); // no chroma location, timing, buffering or structure
    put(to, 1, 1); // bitstream_restriction_flag
    put(to, 1, 1); // motion may point outside the picture
    put_golomb(to, 0);
    put_golomb(to, 0); // no limit of bytes or bits
    put_golomb(to, 16);
    put_golomb(to, 16); // nor of motion
    put_golomb(to, 0);  // max_num_reorder_frames
    put_golomb(to, references);
}

// Baseline alone, which has no fields between the level and these.
static bool rewrite(Bits *from, Bits *to) {
    if (copy(from, to, 8) != 0x27 || copy(from, to, 8) != 66)
        return false;
    copy(from, to, 16);
    copy_golomb(from, to);
    copy_golomb(from, to);
    unsigned order = copy_golomb(from, to);
    if (order == 0)
        copy_golomb(from, to);
    else if (order != 2)
        return false;
    unsigned references = copy_golomb(from, to);
    copy(from, to, 1);
    copy_golomb(from, to);
    copy_golomb(from, to);
    if (!copy(from, to, 1))
        return false; // interlaced
    copy(from, to, 1);
    if (copy(from, to, 1))
        for (int side = 0; side < 4; ++side)
            copy_golomb(from, to);
    put_usability(to, references);
    put(to, 1, 1);
    return from->at < from->end && to->at < to->end;
}

// Within a unit no two zeros may come before a byte up to 3, so a 3 is put between.
static size_t escape(const Bits *from, uint8_t to[HEADER_MOST]) {
    size_t length = 0, zeros = 0;
    for (unsigned i = 0; i < (from->at + 7) / 8; ++i) {
        if (zeros == 2 && from->bytes[i] <= 3) {
            to[length++] = 3;
            zeros = 0;
        }
        to[length++] = from->bytes[i];
        zeros = from->bytes[i] ? 0 : zeros + 1;
    }
    return length;
}

size_t header_without_reordering(const uint8_t *sps, size_t length, uint8_t to[HEADER_MOST]) {
    Bits from = {0}, written = {.end = HEADER_MOST / 2 * 8};
    if (length > HEADER_MOST / 2)
        return 0;
    for (size_t i = 0; i < length; ++i)
        if (i < 2 || sps[i] != 3 || sps[i - 1] || sps[i - 2])
            from.bytes[from.end / 8] = sps[i], from.end += 8;
    return rewrite(&from, &written) ? escape(&written, to) : 0;
}
