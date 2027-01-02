#include "encoder.h"
#include <CoreMedia/CoreMedia.h>
#include <VideoToolbox/VideoToolbox.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

// What VideoToolbox calls a codec.
typedef struct {
    CMVideoCodecType type;
    const CFStringRef *profile;
    OSStatus (*parameter_set)(CMFormatDescriptionRef format, size_t index, const uint8_t **set,
                              size_t *length, size_t *count, int *header);
} Kind;

static const Kind KINDS[] = {
    [H264] = {kCMVideoCodecType_H264, &kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel,
              CMVideoFormatDescriptionGetH264ParameterSetAtIndex},
    [H265] = {kCMVideoCodecType_HEVC, &kVTProfileLevel_HEVC_Main_AutoLevel,
              CMVideoFormatDescriptionGetHEVCParameterSetAtIndex},
};

typedef struct {
    dispatch_semaphore_t ready;
    int wake;
    CMSampleBufferRef sample;
    bool dropped;
} Frame;

struct Encoder {
    Codec codec;
    VTCompressionSessionRef session;
    uint32_t fps;
    int64_t index;
    Frame frames[OUTSTANDING];
    unsigned submitted, taken;
    unsigned char *packet;
    size_t capacity;
};

static void encoded(void *context, void *source, OSStatus status, VTEncodeInfoFlags flags,
                    CMSampleBufferRef sample) {
    (void)context;
    Frame *frame = source;
    int wake = frame->wake;
    frame->dropped = !status && (flags & kVTEncodeInfo_FrameDropped);
    if (!status && !frame->dropped && sample)
        frame->sample = (CMSampleBufferRef)CFRetain(sample);
    dispatch_semaphore_signal(frame->ready);
    while (write(wake, "!", 1) < 0 && errno == EINTR) {
    }
}

static CFDictionaryRef setting(CFStringRef key, CFTypeRef value) {
    const void *keys[] = {key}, *values[] = {value};
    return CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks,
                              &kCFTypeDictionaryValueCallBacks);
}

static bool set(VTCompressionSessionRef session, CFStringRef key, CFTypeRef value) {
    return !VTSessionSetProperty(session, key, value);
}

static bool set_number(VTCompressionSessionRef session, CFStringRef key, double value) {
    CFNumberRef number = CFNumberCreate(NULL, kCFNumberDoubleType, &value);
    bool ok = set(session, key, number);
    CFRelease(number);
    return ok;
}

static VTCompressionSessionRef create(const Settings *settings) {
    int type = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
    CFNumberRef format = CFNumberCreate(NULL, kCFNumberIntType, &type);
    CFDictionaryRef attributes = setting(kCVPixelBufferPixelFormatTypeKey, format);
    CFDictionaryRef hardware =
        setting(kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder, kCFBooleanTrue);
    VTCompressionSessionRef session = NULL;
    VTCompressionSessionCreate(NULL, settings->width, settings->height, KINDS[settings->codec].type, hardware,
                               attributes, NULL, encoded, NULL, &session);
    CFRelease(hardware);
    CFRelease(attributes);
    CFRelease(format);
    return session;
}

static bool configure(VTCompressionSessionRef session, const Settings *settings) {
    uint32_t kbps = settings->kbps;
    if (!kbps && !getenv("APERTURE_VT_UNBOUNDED"))
        kbps = best_kbps(settings);
    set(session, kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, kCFBooleanTrue);
    // Only H.265 knows this one.
    set(session, kVTCompressionPropertyKey_AllowOpenGOP, kCFBooleanFalse);
    return set(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue) &&
           set(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse) &&
           set(session, kVTCompressionPropertyKey_ProfileLevel, *KINDS[settings->codec].profile) &&
           set(session, kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2) &&
           set_number(session, kVTCompressionPropertyKey_MaxKeyFrameInterval, INT32_MAX) &&
           set_number(session, kVTCompressionPropertyKey_ExpectedFrameRate, settings->fps) &&
           (kbps ? set_number(session, kVTCompressionPropertyKey_AverageBitRate, kbps * 1000.)
                 : set_number(session, kVTCompressionPropertyKey_Quality, 0.9)) &&
           !VTCompressionSessionPrepareToEncodeFrames(session);
}

Encoder *encoder_open(const Settings *settings, int wake) {
    Encoder *encoder = calloc(1, sizeof *encoder);
    if (!encoder)
        return NULL;
    encoder->codec = settings->codec;
    encoder->fps = settings->fps;
    for (int i = 0; i < OUTSTANDING; ++i)
        encoder->frames[i] = (Frame){.ready = dispatch_semaphore_create(0), .wake = wake};
    encoder->session = create(settings);
    if (!encoder->session || !configure(encoder->session, settings)) {
        fprintf(stderr, "APG4 VideoToolbox gives no session\n");
        encoder_close(encoder);
        return NULL;
    }
    fprintf(stderr, "APG4 VideoToolbox %s %ux%u %u fps %u kbps\n", codec_name(settings->codec),
            settings->width, settings->height, settings->fps, settings->kbps);
    return encoder;
}

void encoder_close(Encoder *encoder) {
    if (!encoder)
        return;
    if (encoder->session) {
        VTCompressionSessionCompleteFrames(encoder->session, kCMTimeInvalid);
        VTCompressionSessionInvalidate(encoder->session);
        CFRelease(encoder->session);
    }
    for (int i = 0; i < OUTSTANDING; ++i) {
        dispatch_release(encoder->frames[i].ready);
        if (encoder->frames[i].sample)
            CFRelease(encoder->frames[i].sample);
    }
    free(encoder->packet);
    free(encoder);
}

bool encoder_submit(Encoder *encoder, CVPixelBufferRef surface, bool keyframe) {
    CVPixelBufferPoolRef pool = VTCompressionSessionGetPixelBufferPool(encoder->session);
    CVPixelBufferRef nv12 = NULL;
    if (!pool || CVPixelBufferPoolCreatePixelBuffer(NULL, pool, &nv12))
        return false;
    bool ok = !apv_convert(surface, nv12);
    if (ok) {
        CFDictionaryRef options =
            keyframe ? setting(kVTEncodeFrameOptionKey_ForceKeyFrame, kCFBooleanTrue) : NULL;
        ok = !VTCompressionSessionEncodeFrame(encoder->session, nv12,
                                              CMTimeMake(encoder->index, encoder->fps),
                                              CMTimeMake(1, encoder->fps), options,
                                              &encoder->frames[encoder->submitted % OUTSTANDING], NULL);
        if (options)
            CFRelease(options);
    }
    CVPixelBufferRelease(nv12);
    if (!ok)
        return false;
    ++encoder->index;
    ++encoder->submitted;
    return true;
}

static bool reserve(Encoder *encoder, size_t size) {
    if (encoder->capacity >= size)
        return true;
    unsigned char *packet = realloc(encoder->packet, size);
    if (!packet)
        return false;
    encoder->packet = packet;
    encoder->capacity = size;
    return true;
}

static const unsigned char START[4] = {0, 0, 0, 1};

// How long the parameter sets are in Annex B, which also go to `into` if it is given. Zero when they
// cannot be had.
static size_t parameter_sets(const Kind *kind, CMFormatDescriptionRef format, unsigned char *into) {
    size_t count = 1, size = 0;
    for (size_t i = 0; i < count; ++i) {
        const uint8_t *set;
        size_t length;
        int header;
        if (kind->parameter_set(format, i, &set, &length, &count, &header) || header != sizeof START)
            return 0;
        uint8_t told[HEADER_MOST];
        size_t told_length = header_without_reordering(set, length, told);
        if (told_length) {
            set = told;
            length = told_length;
        }
        if (into) {
            memcpy(into + size, START, sizeof START);
            memcpy(into + size + sizeof START, set, length);
        }
        size += sizeof START + length;
    }
    return size;
}

// Lengths before the units become start codes, and a keyframe gets its parameter sets.
static bool to_annex_b(Encoder *encoder, CMSampleBufferRef sample, const unsigned char **data,
                       uint32_t *length, bool *keyframe) {
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
    CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
    if (!block || !format)
        return false;
    const Kind *kind = &KINDS[encoder->codec];
    size_t size = CMBlockBufferGetDataLength(block);
    size_t sets = parameter_sets(kind, format, NULL);
    if (!size || !sets || size + sets > LARGEST_FRAME || !reserve(encoder, sets + size))
        return false;
    unsigned char *units = encoder->packet + sets;
    if (CMBlockBufferCopyDataBytes(block, 0, size, units))
        return false;
    *keyframe = false;
    for (size_t at = 0; at < size;) {
        if (size - at <= sizeof START)
            return false;
        uint32_t unit = read_u32(units + at);
        if (!unit || unit > size - at - sizeof START)
            return false;
        memcpy(units + at, START, sizeof START);
        at += sizeof START;
        *keyframe |= is_keyframe_unit(encoder->codec, units[at]);
        at += unit;
    }
    if (*keyframe)
        parameter_sets(kind, format, encoder->packet);
    *data = *keyframe ? encoder->packet : units;
    *length = (uint32_t)(size + (*keyframe ? sets : 0));
    return true;
}

bool encoder_take(Encoder *encoder, const unsigned char **data, uint32_t *length, bool *keyframe) {
    Frame *frame = &encoder->frames[encoder->taken++ % OUTSTANDING];
    dispatch_semaphore_wait(frame->ready, DISPATCH_TIME_FOREVER);
    CMSampleBufferRef sample = frame->sample;
    frame->sample = NULL;
    *length = 0;
    *keyframe = false;
    if (!sample)
        return frame->dropped;
    bool ok = to_annex_b(encoder, sample, data, length, keyframe);
    CFRelease(sample);
    return ok;
}
