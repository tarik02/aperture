// What the guest says to the host: markers among the GPU's commands, and requests to the
// encoder. Both are described in encode/README.md.
#pragma once
#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

enum {
    KEY = 64,
    MARKER = 103,
    REQUEST = 40,
    OUTSTANDING = 2,
    LONGEST_SIDE = 4096,
    LARGEST_FRAME = 16 << 20,
    // A request can overtake the marker of its texture, which goes through the GPU's queue.
    TEXTURE_WAIT_MS = 250,
};

typedef struct {
    uint64_t source, generation;
} Texture;

typedef enum {
    H264 = 1,
    H265 = 2,
} Codec;

typedef struct {
    Codec codec;
    uint32_t width, height, fps;
    uint32_t kbps;  // 0 is the best quality
} Settings;

typedef struct {
    Settings settings;
    bool keyframe;
    Texture texture;
} Request;

static inline bool valid_key(const char *key) {
    return key && strlen(key) == KEY && strspn(key, "0123456789abcdef") == KEY;
}

static inline bool same_key(const char *a, const char *b) {
    unsigned char differs = 0;
    for (size_t i = 0; i < KEY; ++i)
        differs |= (unsigned char)a[i] ^ (unsigned char)b[i];
    return !differs;
}

static inline bool read_hex(const char digits[16], uint64_t *value) {
    *value = 0;
    for (size_t i = 0; i < 16; ++i) {
        char c = digits[i];
        int digit = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
        if (digit < 0)
            return false;
        *value = *value << 4 | (unsigned)digit;
    }
    return *value != 0;
}

static inline bool is_marker(const char *message, size_t length) {
    return length >= 5 && !memcmp(message, "APV2:", 5);
}

// APV2:<texture key>:<source>:<generation>
static inline bool read_marker(const char *message, size_t length, const char key[KEY], Texture *texture) {
    return length == MARKER && is_marker(message, length) && same_key(message + 5, key) &&
           message[69] == ':' && read_hex(message + 70, &texture->source) && message[86] == ':' &&
           read_hex(message + 87, &texture->generation);
}

static inline uint32_t read_u32(const unsigned char bytes[4]) {
    return (uint32_t)bytes[0] << 24 | (uint32_t)bytes[1] << 16 | (uint32_t)bytes[2] << 8 | bytes[3];
}

static inline uint64_t read_u64(const unsigned char bytes[8]) {
    return (uint64_t)read_u32(bytes) << 32 | read_u32(bytes + 4);
}

static inline bool valid_codec(uint32_t codec) { return codec == H264 || codec == H265; }

static inline const char *codec_name(Codec codec) { return codec == H265 ? "H.265" : "H.264"; }

static inline int unit_type(Codec codec, unsigned char header) {
    return codec == H265 ? header >> 1 & 63 : header & 31;
}

// Whether a unit that begins with this byte is a part of a picture that decoding can start at.
static inline bool is_keyframe_unit(Codec codec, unsigned char header) {
    int type = unit_type(codec, header);
    return codec == H265 ? type >= 16 && type <= 21 : type == 5;
}

// Whether it is the first of the parameter sets: the VPS of H.265, the SPS of H.264.
static inline bool is_first_set_unit(Codec codec, unsigned char header) {
    return unit_type(codec, header) == (codec == H265 ? 32 : 7);
}

static inline bool valid_side(uint32_t side) {
    return side >= 2 && side <= LONGEST_SIDE && side % 2 == 0;
}

static inline bool read_request(const unsigned char bytes[REQUEST], Request *request) {
    *request = (Request){
        .settings =
            {
                .codec = (Codec)read_u32(bytes),
                .width = read_u32(bytes + 4),
                .height = read_u32(bytes + 8),
                .fps = read_u32(bytes + 12),
                .kbps = read_u32(bytes + 16),
            },
        .keyframe = read_u32(bytes + 20) != 0,
        .texture = {read_u64(bytes + 24), read_u64(bytes + 32)},
    };
    const Settings *settings = &request->settings;
    return valid_codec(settings->codec) && valid_side(settings->width) && valid_side(settings->height) &&
           settings->fps && settings->fps <= 240 && settings->kbps <= 100000 && request->texture.source &&
           request->texture.generation;
}

static inline bool same_settings(const Settings *a, const Settings *b) {
    return a->codec == b->codec && a->width == b->width && a->height == b->height && a->fps == b->fps &&
           a->kbps == b->kbps;
}

// For an encoder that takes the best quality as a bitrate only: left without a bound, one
// spends 100 Mbit/s and more on moving 4K.
static inline uint32_t best_kbps(const Settings *settings) {
    double area = (double)settings->width * settings->height / (3840. * 2160.);
    return (uint32_t)fmin(100000., fmax(2500., 20000. * pow(area, 0.75)));
}
