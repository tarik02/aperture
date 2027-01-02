#include "sps.h"
#include <stdbool.h>
#include <string.h>

enum { ROOM = 16, EXTENDED_SAR = 255 };

typedef struct {
    uint8_t bytes[LONGEST_SPS];
    size_t at, end;  // in bits
} Bits;

static unsigned read(Bits *bits, int count) {
    unsigned value = 0;
    for (; count; --count, ++bits->at) {
        unsigned bit = bits->at < bits->end ? bits->bytes[bits->at / 8] >> (7 - bits->at % 8) & 1 : 0;
        value = value << 1 | bit;
    }
    return value;
}

static unsigned read_golomb(Bits *bits) {
    int zeros = 0;
    while (bits->at < bits->end && !read(bits, 1))
        ++zeros;
    return zeros < 32 ? (1u << zeros) - 1 + read(bits, zeros) : 0;
}

static void write(Bits *bits, unsigned value, int count) {
    while (count--) {
        uint8_t mask = 0x80 >> bits->at % 8, *byte = &bits->bytes[bits->at / 8];
        *byte = value >> count & 1 ? *byte | mask : *byte & ~mask;
        ++bits->at;
    }
}

static void write_golomb(Bits *bits, unsigned value) {
    int length = 32 - __builtin_clz(value + 1);
    write(bits, value + 1, 2 * length - 1);
}

// Goes to the flag of the restrictions, the last thing in the SPS, for the profiles without the
// fields of High. False when there is none, or it is set.
static bool find_restrictions(Bits *bits, unsigned *references) {
    read(bits, 8);  // the unit's header
    unsigned profile = read(bits, 8);
    read(bits, 16);  // constraints, level
    read_golomb(bits);
    read_golomb(bits);
    unsigned order = read_golomb(bits);
    if (profile != 66 || order == 1)
        return false;
    if (order == 0)
        read_golomb(bits);
    *references = read_golomb(bits);
    read(bits, 1);
    read_golomb(bits);
    read_golomb(bits);
    if (!read(bits, 1))  // of frames alone
        read(bits, 1);
    read(bits, 1);
    if (read(bits, 1))  // cropped
        for (int side = 0; side < 4; ++side)
            read_golomb(bits);
    if (!read(bits, 1))  // no more about how it is shown
        return false;
    if (read(bits, 1) && read(bits, 8) == EXTENDED_SAR)
        read(bits, 32);
    if (read(bits, 1))  // overscan
        read(bits, 1);
    if (read(bits, 1)) {  // video signal
        read(bits, 4);
        if (read(bits, 1))
            read(bits, 24);
    }
    if (read(bits, 1)) {  // where chroma is
        read_golomb(bits);
        read_golomb(bits);
    }
    if (read(bits, 1))  // timing
        read(bits, 65);
    bool buffers = read(bits, 1) | read(bits, 1);
    read(bits, 1);
    size_t flag = bits->at;
    bool set = read(bits, 1);
    bits->at = flag;
    return !buffers && !set && flag < bits->end;
}

// Without the bytes that keep start codes out.
static void unescape(const uint8_t *from, size_t length, Bits *into) {
    size_t size = 0;
    for (size_t i = 0; i < length; ++i)
        if (i < 2 || from[i] != 3 || from[i - 1] || from[i - 2])
            into->bytes[size++] = from[i];
    into->end = 8 * size;
}

static size_t escape(const Bits *from, uint8_t into[LONGEST_SPS]) {
    size_t size = 0;
    int zeros = 0;
    for (size_t i = 0; i < from->at / 8 && size + 2 <= LONGEST_SPS; ++i) {
        if (zeros == 2 && from->bytes[i] <= 3) {
            into[size++] = 3;
            zeros = 0;
        }
        into[size++] = from->bytes[i];
        zeros = from->bytes[i] ? 0 : zeros + 1;
    }
    return size;
}

size_t sps_in_order(const uint8_t *sps, size_t length, uint8_t into[LONGEST_SPS]) {
    if (length > LONGEST_SPS - 2 * ROOM)
        return 0;
    Bits bits = {0};
    unsigned references;
    unescape(sps, length, &bits);
    if (!find_restrictions(&bits, &references)) {
        memcpy(into, sps, length);
        return length;
    }
    write(&bits, 1, 1);
    write(&bits, 1, 1);        // motion may point out of the picture
    write_golomb(&bits, 0);    // no bound to a picture's bytes
    write_golomb(&bits, 0);    // nor to a macroblock's bits
    write_golomb(&bits, 10);   // and the longest motion vectors
    write_golomb(&bits, 10);
    write_golomb(&bits, 0);    // no frame comes after one that is shown later
    write_golomb(&bits, references);
    write(&bits, 1, 1);  // the end
    write(&bits, 0, (8 - bits.at % 8) % 8);
    return escape(&bits, into);
}
