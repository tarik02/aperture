#include <Accelerate/Accelerate.h>
#include <CoreMedia/CoreMedia.h>
#include <CoreVideo/CoreVideo.h>
#include <VideoToolbox/VideoToolbox.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct {
    dispatch_semaphore_t ready;
    int wake_fd;
    int force;
    CMSampleBufferRef sample;
} Pending;

static Pending pending[2];
static unsigned submitted, received;
static VTCompressionSessionRef session;
static int64_t frame_index;
static vImage_ARGBToYpCbCr rgb_to_nv12;
static unsigned char *packet;
static size_t capacity;

void encoder_reset(void) {
    if (session) {
        if (submitted != received) VTCompressionSessionCompleteFrames(session, kCMTimeInvalid);
        VTCompressionSessionInvalidate(session);
        CFRelease(session);
        session = NULL;
    }
    frame_index = 0;
    for (unsigned i = 0; i < 2; ++i) {
        if (pending[i].ready) dispatch_release(pending[i].ready);
        if (pending[i].sample) CFRelease(pending[i].sample);
        pending[i] = (Pending){0};
    }
    submitted = received = 0;
    free(packet);
    packet = NULL;
    capacity = 0;
}

static void output(void *context, void *frame, OSStatus status, VTEncodeInfoFlags flags,
                   CMSampleBufferRef sample) {
    (void)context;
    Pending *p = frame;
    int fd = p->wake_fd;
    if (!status && !(flags & kVTEncodeInfo_FrameDropped) && sample)
        p->sample = (CMSampleBufferRef)CFRetain(sample);
    if (fd >= 0) {
        dispatch_semaphore_signal(p->ready);
        while (write(fd, "!", 1) < 0 && errno == EINTR) {}
    }
}

static OSStatus number(CFStringRef key, double value) {
    CFNumberRef n = CFNumberCreate(NULL, kCFNumberDoubleType, &value);
    if (!n) return -1;
    OSStatus status = VTSessionSetProperty(session, key, n);
    CFRelease(n);
    return status;
}

static CFDictionaryRef setting(CFStringRef key, CFTypeRef value) {
    const void *keys[] = {key}, *values[] = {value};
    return CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks,
                              &kCFTypeDictionaryValueCallBacks);
}

static OSStatus begin(unsigned w, unsigned h, unsigned fps, unsigned kbps) {
    vImage_YpCbCrPixelRange range = {16, 128, 235, 240, 235, 16, 240, 16};
    if (vImageConvert_ARGBToYpCbCr_GenerateConversion(kvImage_ARGBToYpCbCrMatrix_ITU_R_709_2,
            &range, &rgb_to_nv12, kvImageARGB8888, kvImage420Yp8_CbCr8, kvImageNoFlags)) return -1;
    int type = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
    CFNumberRef format = CFNumberCreate(NULL, kCFNumberIntType, &type);
    if (!format) return -1;
    CFDictionaryRef attributes = setting(kCVPixelBufferPixelFormatTypeKey, format);
    CFRelease(format);
    if (!attributes) return -1;
    CFDictionaryRef spec = setting(kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder,
                                   kCFBooleanTrue);
    if (!spec) {
        CFRelease(attributes);
        return -1;
    }
    OSStatus status = VTCompressionSessionCreate(NULL, w, h, kCMVideoCodecType_H264,
                                                 spec, attributes, NULL, output, NULL, &session);
    CFRelease(spec);
    CFRelease(attributes);
    if (status) return status;
    status = VTSessionSetProperty(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
    if (status) return status;
    status = VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
    if (status) return status;
    status = VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel,
                                  kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel);
    if (status) return status;
    status = VTSessionSetProperty(session, kVTCompressionPropertyKey_YCbCrMatrix,
                                  kCVImageBufferYCbCrMatrix_ITU_R_709_2);
    if (status) return status;
    status = number(kVTCompressionPropertyKey_ExpectedFrameRate, fps);
    if (status) return status;
    VTSessionSetProperty(session, kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality,
                         kCFBooleanTrue);
    status = kbps ? number(kVTCompressionPropertyKey_AverageBitRate, kbps * 1000.)
                  : number(kVTCompressionPropertyKey_Quality, 0.9);
    if (status) return status;
    status = VTCompressionSessionPrepareToEncodeFrames(session);
    if (status) return status;
    CFTypeRef hardware = NULL;
    status = VTSessionCopyProperty(session, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder,
                                   NULL, &hardware);
    int ready = hardware == kCFBooleanTrue;
    if (hardware) CFRelease(hardware);
    if (status || !ready) return -1;
    fprintf(stderr, "VideoToolbox H264 hardware %ux%u %u fps %u kbps\n", w, h, fps, kbps);
    return 0;
}

static vImage_Buffer plane(CVPixelBufferRef pixels, size_t i) {
    return (vImage_Buffer){CVPixelBufferGetBaseAddressOfPlane(pixels, i),
                           CVPixelBufferGetHeightOfPlane(pixels, i),
                           CVPixelBufferGetWidthOfPlane(pixels, i),
                           CVPixelBufferGetBytesPerRowOfPlane(pixels, i)};
}

static OSStatus convert(const unsigned char *rgba, unsigned w, unsigned h, CVPixelBufferRef *out) {
    CVPixelBufferPoolRef pool = VTCompressionSessionGetPixelBufferPool(session);
    if (!pool) return -1;
    OSStatus status = CVPixelBufferPoolCreatePixelBuffer(NULL, pool, out);
    if (status) return status;
    CVPixelBufferRef pixels = *out;
    if (CVPixelBufferGetWidth(pixels) != w || CVPixelBufferGetHeight(pixels) != h ||
        CVPixelBufferGetPixelFormatType(pixels) != kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange)
        return -1;
    if (!frame_index) fprintf(stderr, "VideoToolbox NV12 IOSurface=%s\n",
                              CVPixelBufferGetIOSurface(pixels) ? "yes" : "no");
    status = CVPixelBufferLockBaseAddress(pixels, 0);
    if (status) return status;
    vImage_Buffer src = {(void *)rgba, h, w, 4ULL * w};
    vImage_Buffer y = plane(pixels, 0), uv = plane(pixels, 1);
    const uint8_t argb[] = {3, 0, 1, 2};
    vImage_Error err = vImageConvert_ARGB8888To420Yp8_CbCr8(&src, &y, &uv, &rgb_to_nv12,
                                                          argb, kvImageNoFlags);
    status = CVPixelBufferUnlockBaseAddress(pixels, 0);
    return err ? (OSStatus)err : status;
}

static int annex_b(CMSampleBufferRef sample, int force_idr, const unsigned char **out,
                   unsigned *out_len) {
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
    CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
    if (!block || !format) return -1;
    const uint8_t *sps, *pps;
    size_t sps_len, pps_len;
    int header_len;
    if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 0, &sps, &sps_len, NULL, &header_len) ||
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 1, &pps, &pps_len, NULL, NULL) ||
        header_len != 4) return -1;
    size_t size = CMBlockBufferGetDataLength(block);
    size_t prefix = 8 + sps_len + pps_len;
    if (!size || prefix > UINT_MAX || size > UINT_MAX - prefix) return -1;
    if (capacity < prefix + size) {
        unsigned char *p = realloc(packet, prefix + size);
        if (!p) return -1;
        packet = p;
        capacity = prefix + size;
    }
    unsigned char *data = packet + prefix;
    if (CMBlockBufferCopyDataBytes(block, 0, size, data)) return -1;
    int idr = 0;
    for (size_t i = 0; i < size;) {
        if (size - i < 5) return -1;
        uint32_t length;
        memcpy(&length, data + i, 4);
        length = CFSwapInt32BigToHost(length);
        if (!length || length > size - i - 4) return -1;
        idr |= (data[i + 4] & 31) == 5;
        memcpy(data + i, "\0\0\0\1", 4);
        i += 4 + length;
    }
    if (force_idr && !idr) return -1;
    if (idr) {
        memcpy(packet, "\0\0\0\1", 4);
        memcpy(packet + 4, sps, sps_len);
        memcpy(packet + 4 + sps_len, "\0\0\0\1", 4);
        memcpy(packet + 8 + sps_len, pps, pps_len);
    }
    *out = idr ? packet : data;
    *out_len = (unsigned)(size + (idr ? prefix : 0));
    return 0;
}

int encode_submit(const unsigned char *rgba, unsigned width, unsigned height, unsigned fps,
                  unsigned kbps, int force_idr, int wake_fd) {
    if (!rgba || !width || !height || !fps || ((width | height) & 1) ||
        width > INT_MAX || height > INT_MAX || fps > INT_MAX || submitted - received >= 2)
        return -1;
    OSStatus status = session ? 0 : begin(width, height, fps, kbps);
    if (status) return status;
    Pending *p = &pending[submitted % 2];
    if (wake_fd >= 0 && !p->ready) {
        p->ready = dispatch_semaphore_create(0);
        if (!p->ready) return -1;
    }
    p->wake_fd = wake_fd;
    p->force = force_idr || frame_index == 0;
    CVPixelBufferRef pixels = NULL;
    status = convert(rgba, width, height, &pixels);
    if (!status) {
        CFDictionaryRef options = p->force ? setting(kVTEncodeFrameOptionKey_ForceKeyFrame, kCFBooleanTrue) : NULL;
        status = VTCompressionSessionEncodeFrame(session, pixels, CMTimeMake(frame_index++, fps),
                                                  CMTimeMake(1, fps), options, p, NULL);
        if (options) CFRelease(options);
    }
    if (pixels) CVPixelBufferRelease(pixels);
    if (status) return status;
    ++submitted;
    return 0;
}

int encode_receive(const unsigned char **out, unsigned *out_len) {
    if (!out || !out_len || received == submitted) return -1;
    Pending *p = &pending[received % 2];
    if (p->wake_fd < 0) {
        if (VTCompressionSessionCompleteFrames(session, kCMTimeInvalid)) return -1;
    } else if (dispatch_semaphore_wait(p->ready, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC))) {
        return -1;
    }
    if (!p->sample) return -1;
    int status = annex_b(p->sample, p->force, out, out_len);
    CFRelease(p->sample);
    p->sample = NULL;
    ++received;
    return status;
}

int encode_frame(const unsigned char *rgba, unsigned width, unsigned height, unsigned fps,
                 unsigned kbps, int force_idr, const unsigned char **out, unsigned *out_len) {
    int status = encode_submit(rgba, width, height, fps, kbps, force_idr, -1);
    if (!status) status = encode_receive(out, out_len);
    if (status) {
        fprintf(stderr, "VideoToolbox encode failed: %d\n", status);
        encoder_reset();
    }
    return status;
}
