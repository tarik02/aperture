#include "encoder.h"
#include <CoreMedia/CoreMedia.h>
#include <VideoToolbox/VideoToolbox.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

typedef struct {
    dispatch_semaphore_t ready;
    int wake;
    CMSampleBufferRef sample;
    bool dropped;
} Frame;

struct Encoder {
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
    VTCompressionSessionCreate(NULL, settings->width, settings->height, kCMVideoCodecType_H264, hardware,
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
    return set(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue) &&
           set(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse) &&
           set(session, kVTCompressionPropertyKey_ProfileLevel,
               kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel) &&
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
    encoder->fps = settings->fps;
    for (int i = 0; i < OUTSTANDING; ++i)
        encoder->frames[i] = (Frame){.ready = dispatch_semaphore_create(0), .wake = wake};
    encoder->session = create(settings);
    if (!encoder->session || !configure(encoder->session, settings)) {
        fprintf(stderr, "APG3 VideoToolbox gives no session\n");
        encoder_close(encoder);
        return NULL;
    }
    fprintf(stderr, "APG3 VideoToolbox H.264 %ux%u %u fps %u kbps\n", settings->width, settings->height,
            settings->fps, settings->kbps);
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

// Lengths before the units become start codes, and a keyframe gets its parameter sets.
static bool to_annex_b(Encoder *encoder, CMSampleBufferRef sample, const unsigned char **data,
                       uint32_t *length, bool *keyframe) {
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
    CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
    const uint8_t *sps, *pps;
    size_t sps_length, pps_length;
    int header;
    if (!block || !format ||
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 0, &sps, &sps_length, NULL, &header) ||
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 1, &pps, &pps_length, NULL, NULL) ||
        header != sizeof START)
        return false;
    uint8_t told[HEADER_MOST];
    size_t told_length = header_without_reordering(sps, sps_length, told);
    if (told_length) {
        sps = told;
        sps_length = told_length;
    }
    size_t size = CMBlockBufferGetDataLength(block);
    size_t sets = 2 * sizeof START + sps_length + pps_length;
    if (!size || size + sets > LARGEST_FRAME || !reserve(encoder, sets + size))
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
        *keyframe |= (units[at] & 31) == 5;
        at += unit;
    }
    if (*keyframe) {
        unsigned char *into = encoder->packet;
        memcpy(into, START, sizeof START);
        memcpy(into + sizeof START, sps, sps_length);
        into += sizeof START + sps_length;
        memcpy(into, START, sizeof START);
        memcpy(into + sizeof START, pps, pps_length);
    }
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
