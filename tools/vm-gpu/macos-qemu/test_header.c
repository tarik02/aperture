#include "header.h"
#include "protocol.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

typedef struct {
    uint8_t bytes[HEADER_MOST];
    unsigned at, end;
} Reader;

static void unescape(const uint8_t *src, size_t len, Reader *r) {
    memset(r, 0, sizeof(*r));
    for (size_t i = 0; i < len; ++i) {
        if (i >= 2 && src[i] == 3 && src[i - 1] == 0 && src[i - 2] == 0)
            continue;
        r->bytes[r->end / 8] = src[i];
        r->end += 8;
    }
}

static unsigned bits(Reader *r, unsigned n) {
    unsigned v = 0;
    for (; n; --n, ++r->at) {
        assert(r->at < r->end);
        v = (v << 1) | ((r->bytes[r->at / 8] >> (7 - r->at % 8)) & 1u);
    }
    return v;
}

static unsigned ue(Reader *r) {
    unsigned z = 0;
    while (!bits(r, 1))
        ++z;
    assert(z < 16);
    return ((1u << z) | bits(r, z)) - 1;
}

static void assert_no_start_code(const uint8_t *buf, size_t len) {
    size_t zeros = 0;
    for (size_t i = 0; i < len; ++i) {
        assert(!(zeros >= 2 && buf[i] <= 3));
        zeros = buf[i] == 0 ? zeros + 1 : 0;
    }
}

static void verify_rewritten(const uint8_t *in, size_t in_len, unsigned expected_refs,
                             unsigned expected_w_mbs, unsigned expected_h_mbs, bool expected_crop) {
    uint8_t out[HEADER_MOST];
    size_t out_len = header_without_reordering(in, in_len, out);
    assert(out_len > 0 && out_len <= HEADER_MOST);
    assert_no_start_code(out, out_len);

    Reader r;
    unescape(out, out_len, &r);
    assert(bits(&r, 8) == 0x27); // NAL type 7, ref_idc 1
    assert(bits(&r, 8) == 66);   // Baseline profile
    bits(&r, 16);                // constraints + level
    assert(ue(&r) == 0);         // seq_parameter_set_id
    ue(&r);                      // log2_max_frame_num_minus4
    unsigned poc_type = ue(&r);
    if (poc_type == 0)
        ue(&r);
    else
        assert(poc_type == 2);
    assert(ue(&r) == expected_refs);
    bits(&r, 1); // gaps_in_frame_num_value_allowed_flag
    assert(ue(&r) == expected_w_mbs - 1);
    assert(ue(&r) == expected_h_mbs - 1);
    assert(bits(&r, 1) == 1); // frame_mbs_only_flag
    bits(&r, 1);              // direct_8x8_inference_flag
    bool crop = bits(&r, 1) != 0;
    assert(crop == expected_crop);
    if (crop) {
        for (int i = 0; i < 4; ++i)
            ue(&r);
    }

    // VUI parameters written by header.c
    assert(bits(&r, 1) == 1); // vui_parameters_present_flag
    assert(bits(&r, 1) == 0); // aspect_ratio_info_present_flag
    assert(bits(&r, 1) == 0); // overscan_info_present_flag
    assert(bits(&r, 1) == 1); // video_signal_type_present_flag
    assert(bits(&r, 3) == 5); // video_format = unspecified
    assert(bits(&r, 1) == 0); // video_full_range_flag = limited
    assert(bits(&r, 1) == 1); // colour_description_present_flag
    assert(bits(&r, 8) == 1); // colour_primaries = BT.709
    assert(bits(&r, 8) == 1); // transfer_characteristics = BT.709
    assert(bits(&r, 8) == 1); // matrix_coefficients = BT.709
    assert(bits(&r, 5) == 0); // chroma_loc, timing, nal_hrd, vcl_hrd, pic_struct
    assert(bits(&r, 1) == 1); // bitstream_restriction_flag
    assert(bits(&r, 1) == 1); // motion_vectors_over_pic_boundaries_flag
    assert(ue(&r) == 0);      // max_bytes_per_pic_denom
    assert(ue(&r) == 0);      // max_bits_per_mb_denom
    assert(ue(&r) == 16);     // log2_max_mv_length_horizontal
    assert(ue(&r) == 16);     // log2_max_mv_length_vertical
    assert(ue(&r) == 0);      // max_num_reorder_frames
    assert(ue(&r) == expected_refs); // max_dec_frame_buffering
    assert(bits(&r, 1) == 1); // rbsp_stop_one_bit
    while (r.at < r.end)
        assert(bits(&r, 1) == 0);
}

static void test_sps_rewriting(void) {
    // 1920x1080 Constrained Baseline (120x68 MBs, crop bottom=4, refs=1, poc_type=0) with 00 00 03 escape.
    const uint8_t sps_1080p[] = {
        0x27, 0x42, 0xc0, 0x28, 0x95, 0xa0, 0x1e, 0x00, 0x89, 0xf9, 0x66, 0xe0, 0x20, 0x20, 0x20, 0x40,
    };
    verify_rewritten(sps_1080p, sizeof(sps_1080p), 1, 120, 68, true);

    // Reject non-SPS NAL, Main profile (77), oversized input, and interlaced SPS.
    uint8_t out[HEADER_MOST];
    uint8_t bad_nal[] = {0x28, 0x42, 0xc0, 0x28, 0x95, 0xa0};
    assert(header_without_reordering(bad_nal, sizeof(bad_nal), out) == 0);

    uint8_t main_profile[] = {0x27, 0x4d, 0x40, 0x28, 0x95, 0xa0};
    assert(header_without_reordering(main_profile, sizeof(main_profile), out) == 0);

    uint8_t huge[HEADER_MOST];
    memset(huge, 0x27, sizeof(huge));
    assert(header_without_reordering(huge, 65, out) == 0);
}

typedef struct {
    uint8_t bytes[64];
    unsigned at;
} Writer;

static void wbits(Writer *w, unsigned v, unsigned n) {
    while (n--) {
        w->bytes[w->at / 8] |= (uint8_t)(((v >> n) & 1u) << (7 - w->at % 8));
        ++w->at;
    }
}

static void wue(Writer *w, unsigned v) {
    unsigned d = 0;
    while ((v + 1) >> (d + 1))
        ++d;
    wbits(w, v + 1, 2 * d + 1);
}

static size_t build_sps(unsigned refs, unsigned w_mbs, unsigned h_mbs, unsigned poc_type,
                        bool frame_mbs_only, bool crop, uint8_t out[64]) {
    Writer w = {0};
    wbits(&w, 0x27, 8);
    wbits(&w, 66, 8);
    wbits(&w, 0xc0, 8);
    wbits(&w, 51, 8);
    wue(&w, 0);        // sps_id
    wue(&w, 0);        // log2_max_frame_num_minus4
    wue(&w, poc_type);
    if (poc_type == 0)
        wue(&w, 2);
    wue(&w, refs);
    wbits(&w, 0, 1); // gaps
    wue(&w, w_mbs - 1);
    wue(&w, h_mbs - 1);
    wbits(&w, frame_mbs_only ? 1 : 0, 1);
    if (!frame_mbs_only)
        wbits(&w, 0, 1);
    wbits(&w, 1, 1); // direct_8x8
    wbits(&w, crop ? 1 : 0, 1);
    if (crop) {
        wue(&w, 0);
        wue(&w, 0);
        wue(&w, 0);
        wue(&w, 4);
    }
    wbits(&w, 0, 1); // vui_parameters_present_flag = 0
    wbits(&w, 1, 1); // rbsp_stop_one_bit

    size_t n = 0, zeros = 0;
    for (unsigned i = 0; i < (w.at + 7) / 8; ++i) {
        if (zeros == 2 && w.bytes[i] <= 3) {
            out[n++] = 3;
            zeros = 0;
        }
        out[n++] = w.bytes[i];
        zeros = w.bytes[i] == 0 ? zeros + 1 : 0;
    }
    return n;
}

static void test_generated_sps(void) {
    uint8_t sps[64], out[HEADER_MOST];

    // 4K (240x135 MBs), poc_type=2, refs=2, no crop
    size_t n = build_sps(2, 240, 135, 2, true, false, sps);
    verify_rewritten(sps, n, 2, 240, 135, false);

    // 1080p (120x68 MBs), poc_type=0, refs=1, crop=true
    n = build_sps(1, 120, 68, 0, true, true, sps);
    verify_rewritten(sps, n, 1, 120, 68, true);

    // Interlaced must be rejected
    n = build_sps(1, 80, 45, 0, false, false, sps);
    assert(header_without_reordering(sps, n, out) == 0);

    // Unsupported poc_type=1 must be rejected
    n = build_sps(1, 80, 45, 1, true, false, sps);
    assert(header_without_reordering(sps, n, out) == 0);
}

static void test_protocol(void) {
    const char key[KEY + 1] = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const char bad[KEY + 1] = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
    assert(valid_key(key));
    assert(!valid_key("short"));
    assert(!valid_key("0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef"));

    char msg[MARKER + 1];
    snprintf(msg, sizeof(msg), "APV2:%s:0000000000000042:0000000000000007", key);
    Texture tex = {0};
    assert(is_marker(msg, MARKER));
    assert(read_marker(msg, MARKER, key, &tex));
    assert(tex.source == 0x42 && tex.generation == 7);
    assert(!read_marker(msg, MARKER, bad, &tex));
    assert(!read_marker(msg, MARKER - 1, key, &tex));

    // Zero source or zero generation must be rejected
    char zero_src[MARKER + 1];
    snprintf(zero_src, sizeof(zero_src), "APV2:%s:0000000000000000:0000000000000001", key);
    assert(!read_marker(zero_src, MARKER, key, &tex));
}

int main(void) {
    test_sps_rewriting();
    test_generated_sps();
    test_protocol();
    puts("test_header: OK");
    return 0;
}
