#include "sink.h"
#include <CoreMedia/CoreMedia.h>
#include <VideoToolbox/VideoToolbox.h>
#include <arpa/inet.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

int apv_convert(CVPixelBufferRef, CVPixelBufferRef);

typedef struct {
    dispatch_semaphore_t ready;
    int wake_fd;
    int force;
    CMSampleBufferRef sample;
} Pending;

// One encoder thread per lane. VideoToolbox callbacks use only the explicit Pending pointer.
static _Thread_local Pending pending[2];
static _Thread_local unsigned submitted, received;
static _Thread_local VTCompressionSessionRef session;
static _Thread_local int64_t frame_index;

static _Thread_local unsigned char *packet;
static _Thread_local size_t capacity;

static void ap_vt_reset(void) {
    if (session) {
        if (submitted != received)
            VTCompressionSessionCompleteFrames(session, kCMTimeInvalid);
        VTCompressionSessionInvalidate(session);
        CFRelease(session);
        session = NULL;
    }
    frame_index = 0;
    for (unsigned i = 0; i < 2; ++i) {
        if (pending[i].ready)
            dispatch_release(pending[i].ready);
        if (pending[i].sample)
            CFRelease(pending[i].sample);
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
        while (write(fd, "!", 1) < 0 && errno == EINTR) {
        }
    }
}

static OSStatus number(CFStringRef key, double value) {
    CFNumberRef n = CFNumberCreate(NULL, kCFNumberDoubleType, &value);
    if (!n)
        return -1;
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
    int type = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
    CFNumberRef format = CFNumberCreate(NULL, kCFNumberIntType, &type);
    if (!format)
        return -1;
    CFDictionaryRef attributes = setting(kCVPixelBufferPixelFormatTypeKey, format);
    CFRelease(format);
    if (!attributes)
        return -1;
    CFDictionaryRef spec =
        setting(kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder, kCFBooleanTrue);
    if (!spec) {
        CFRelease(attributes);
        return -1;
    }
    OSStatus status = VTCompressionSessionCreate(NULL, w, h, kCMVideoCodecType_H264, spec, attributes, NULL,
                                                 output, NULL, &session);
    CFRelease(spec);
    CFRelease(attributes);
    if (status)
        return status;
    status = VTSessionSetProperty(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
    if (status)
        return status;
    status = VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
    if (status)
        return status;
    status = VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel,
                                  kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel);
    if (status)
        return status;
    status = VTSessionSetProperty(session, kVTCompressionPropertyKey_YCbCrMatrix,
                                  kCVImageBufferYCbCrMatrix_ITU_R_709_2);
    if (status)
        return status;
    status = number(kVTCompressionPropertyKey_ExpectedFrameRate, fps);
    if (status)
        return status;
    VTSessionSetProperty(session, kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality,
                         kCFBooleanTrue);
    if (!kbps && !getenv("APERTURE_VT_UNBOUNDED")) {
        double area = (double)w * h / (3840. * 2160.);
        kbps = (unsigned)fmin(100000., fmax(2500., 20000. * pow(area, 0.75)));
    }
    status = kbps ? number(kVTCompressionPropertyKey_AverageBitRate, kbps * 1000.)
                  : number(kVTCompressionPropertyKey_Quality, 0.9);
    if (status)
        return status;
    status = VTCompressionSessionPrepareToEncodeFrames(session);
    if (status)
        return status;
    CFTypeRef hardware = NULL;
    status = VTSessionCopyProperty(session, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder,
                                   NULL, &hardware);
    int ready = hardware == kCFBooleanTrue;
    if (hardware)
        CFRelease(hardware);
    if (status || !ready)
        return -1;
    fprintf(stderr, "VideoToolbox H264 hardware %ux%u %u fps %u kbps\n", w, h, fps, kbps);
    return 0;
}

static int annex_b(CMSampleBufferRef sample, int force_idr, const unsigned char **out, unsigned *out_len) {
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
    CMFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
    if (!block || !format)
        return -1;
    const uint8_t *sps, *pps;
    size_t sps_len, pps_len;
    int header_len;
    if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 0, &sps, &sps_len, NULL, &header_len) ||
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 1, &pps, &pps_len, NULL, NULL) ||
        header_len != 4)
        return -1;
    size_t size = CMBlockBufferGetDataLength(block);
    size_t prefix = 8 + sps_len + pps_len;
    if (!size || prefix > UINT_MAX || size > UINT_MAX - prefix)
        return -1;
    if (capacity < prefix + size) {
        unsigned char *p = realloc(packet, prefix + size);
        if (!p)
            return -1;
        packet = p;
        capacity = prefix + size;
    }
    unsigned char *data = packet + prefix;
    if (CMBlockBufferCopyDataBytes(block, 0, size, data))
        return -1;
    int idr = 0;
    for (size_t i = 0; i < size;) {
        if (size - i < 5)
            return -1;
        uint32_t length;
        memcpy(&length, data + i, 4);
        length = CFSwapInt32BigToHost(length);
        if (!length || length > size - i - 4)
            return -1;
        idr |= (data[i + 4] & 31) == 5;
        memcpy(data + i, "\0\0\0\1", 4);
        i += 4 + length;
    }
    if (force_idr && !idr)
        return -1;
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

static int ap_vt_submit(CVPixelBufferRef pixels, unsigned fps, unsigned kbps, int force_idr, int wake_fd) {
    if (!pixels || CVPixelBufferGetPixelFormatType(pixels) != kCVPixelFormatType_32BGRA ||
        !CVPixelBufferGetIOSurface(pixels))
        return -1;
    unsigned width = CVPixelBufferGetWidth(pixels), height = CVPixelBufferGetHeight(pixels);
    if (!width || !height || !fps || ((width | height) & 1) || width > INT_MAX || height > INT_MAX ||
        fps > INT_MAX || submitted - received >= 2)
        return -1;
    OSStatus status = session ? 0 : begin(width, height, fps, kbps);
    if (status)
        return status;
    Pending *p = &pending[submitted % 2];
    if (wake_fd >= 0 && !p->ready) {
        p->ready = dispatch_semaphore_create(0);
        if (!p->ready)
            return -1;
    }
    p->wake_fd = wake_fd;
    p->force = force_idr || frame_index == 0;
    CVPixelBufferPoolRef pool = VTCompressionSessionGetPixelBufferPool(session);
    CVPixelBufferRef nv12 = NULL;
    if (!pool || CVPixelBufferPoolCreatePixelBuffer(NULL, pool, &nv12))
        return -1;
    if (apv_convert(pixels, nv12)) {
        CVPixelBufferRelease(nv12);
        return -1;
    }
    CFDictionaryRef options =
        p->force ? setting(kVTEncodeFrameOptionKey_ForceKeyFrame, kCFBooleanTrue) : NULL;
    status = VTCompressionSessionEncodeFrame(session, nv12, CMTimeMake(frame_index++, fps),
                                             CMTimeMake(1, fps), options, p, NULL);
    CVPixelBufferRelease(nv12);
    if (options)
        CFRelease(options);
    if (status)
        return status;
    ++submitted;
    return 0;
}

static int ap_vt_receive(const unsigned char **out, unsigned *out_len) {
    if (!out || !out_len || received == submitted)
        return -1;
    Pending *p = &pending[received % 2];
    if (dispatch_semaphore_wait(p->ready, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC))) {
        return -1;
    }
    if (!p->sample)
        return -1;
    int status = annex_b(p->sample, p->force, out, out_len);
    CFRelease(p->sample);
    p->sample = NULL;
    ++received;
    return status;
}

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}

typedef struct {
    uint64_t generation;
    CVPixelBufferRef frame;
} Capture;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t available = PTHREAD_COND_INITIALIZER;
static Capture captures[APV_LANES][2];
static int listener = -1;
typedef struct {
    char encoder[64], bridge[64];
    unsigned epoch;
    int current, next;
    pthread_cond_t connected;
} Lane;

static Lane lanes[APV_LANES];
static unsigned count;

int apv_lane(const char *marker_key) {
    for (unsigned i = 0; i < count; ++i)
        if (!memcmp(marker_key, lanes[i].bridge, 64))
            return (int)i;
    return -1;
}

void apv_publish(unsigned lane, uint64_t generation, CVPixelBufferRef frame) {
    if (!frame)
        return;
    unsigned epoch = generation >> 56;
    Capture *slot = &captures[lane][generation % 2];
    CVPixelBufferRef previous = NULL;
    pthread_mutex_lock(&lock);
    if (epoch < lanes[lane].epoch || generation <= slot->generation) {
        pthread_mutex_unlock(&lock);
        return;
    }
    if (epoch != lanes[lane].epoch) {
        // A reconnect may reuse a static frame, but a new runner must not.
        Capture *other = &captures[lane][1 - generation % 2];
        previous = other->frame;
        *other = (Capture){0};
        lanes[lane].epoch = epoch;
    }
    CVPixelBufferRef old = slot->frame;
    *slot = (Capture){generation, CVPixelBufferRetain(frame)};
    pthread_cond_broadcast(&available);
    pthread_mutex_unlock(&lock);
    if (old)
        CVPixelBufferRelease(old);
    if (previous)
        CVPixelBufferRelease(previous);
}

static CVPixelBufferRef acquire(unsigned lane, uint64_t generation, unsigned w, unsigned h) {
    Capture *slot = &captures[lane][generation % 2];
    CVPixelBufferRef frame = NULL;
    struct timeval t;
    gettimeofday(&t, NULL);
    long ns = t.tv_usec * 1000L + 120000000L;
    struct timespec deadline = {t.tv_sec + ns / 1000000000L, ns % 1000000000L};
    pthread_mutex_lock(&lock);
    while ((generation >> 56) >= lanes[lane].epoch && (!slot->frame || slot->generation < generation)) {
        if (pthread_cond_timedwait(&available, &lock, &deadline))
            break;
    }
    if (slot->frame && slot->generation == generation && CVPixelBufferGetWidth(slot->frame) == w &&
        CVPixelBufferGetHeight(slot->frame) == h)
        frame = CVPixelBufferRetain(slot->frame);
    pthread_mutex_unlock(&lock);
    return frame;
}

static void trim(unsigned lane) {
    // A static window can request the latest frame again after reconnecting.
    pthread_mutex_lock(&lock);
    Capture *pair = captures[lane];
    Capture *older = pair[0].generation < pair[1].generation ? &pair[0] : &pair[1];
    CVPixelBufferRef frame = older->frame;
    *older = (Capture){0};
    pthread_mutex_unlock(&lock);
    if (frame)
        CVPixelBufferRelease(frame);
    apv_trim(lane);
}

static int write_all(int socket, const void *data, int len) {
    const char *p = data;
    while (len > 0) {
        int n = (int)send(socket, p, len, 0);
        if (n <= 0)
            return 0;
        p += n;
        len -= n;
    }
    return 1;
}

static void serve_apg2(unsigned lane, int client) {
    enum { SLOT = 64 << 20 };
    int wake[2];
    if (pipe(wake))
        return;
    uint32_t previous[4] = {0}, header[7];
    size_t partial = 0;
    int eof = 0, stale = 0;
    unsigned submitted = 0, frames = 0, missed = 0;
    double start[2], elapsed = 0;
    for (;;) {
        unsigned pending = submitted - frames;
        if (eof && !pending)
            break;
        struct pollfd fds[] = {
            {!eof && pending < 2 && partial < sizeof header ? client : -1, POLLIN, 0},
            {wake[0], POLLIN, 0},
        };
        int ready = poll(fds, 2, (pending || partial) ? 5000 : -1);
        if (ready < 0 && errno == EINTR)
            continue;
        if (ready <= 0)
            break;
        if (fds[1].revents) {
            char byte;
            const unsigned char *data;
            unsigned len;
            if (read(wake[0], &byte, 1) != 1 || ap_vt_receive(&data, &len) || !data || !len ||
                len > (16u << 20))
                break;
            elapsed += now() - start[frames % 2];
            uint32_t length = htonl(len);
            if (!write_all(client, &length, 4) || !write_all(client, data, len))
                break;
            if (++frames % 60 == 0)
                fprintf(stderr, "APG2 %ux%u frames=%u latency_mean_ms=%.3f\n", ntohl(previous[0]),
                        ntohl(previous[1]), frames, elapsed * 1000 / frames);
        }
        if (fds[0].revents) {
            ssize_t n = recv(client, (char *)header + partial, sizeof header - partial, 0);
            if (n < 0 && errno == EINTR)
                continue;
            if (n < 0)
                break;
            if (!n)
                eof = 1;
            partial += (size_t)n;
        }
        if (partial != sizeof header)
            continue;
        unsigned width = ntohl(header[0]), height = ntohl(header[1]);
        unsigned fps = ntohl(header[2]), kbps = ntohl(header[3]);
        int force = header[4] != 0;
        if (width < 2 || width > 8192 || height < 2 || height > 8192 || width * height > SLOT / 4 ||
            ((width | height) & 1) || !fps || fps > 240 || kbps > 100000)
            break;
        if (memcmp(header, previous, sizeof previous)) {
            if (submitted != frames)
                continue;
            ap_vt_reset();
            memcpy(previous, header, sizeof previous);
            force = 1;
        }
        unsigned slot = submitted % 2;
        start[slot] = now();
        uint64_t generation = ((uint64_t)ntohl(header[5]) << 32) | ntohl(header[6]);
        CVPixelBufferRef frame = stale ? NULL : acquire(lane, generation, width, height);
        if (!frame) {
            if (submitted != frames) {
                stale = 1;
                continue;
            }
            stale = 0;
            uint32_t zero = 0;
            if (!write_all(client, &zero, 4))
                break;
            missed++;
            partial = 0;
            continue;
        }
        int rc = ap_vt_submit(frame, fps, kbps, force, wake[1]);
        CVPixelBufferRelease(frame);
        if (rc) {
            fprintf(stderr, "APG2 submit failed: %d\n", rc);
            break;
        }
        ++submitted;
        partial = 0;
    }
    ap_vt_reset();
    trim(lane);
    close(wake[0]);
    close(wake[1]);
    fprintf(stderr, "APG2 lane=%u closed: %u frames stale=%u\n", lane + 1, frames, missed);
}

static void *worker(void *arg) {
    Lane *lane = arg;
    for (;;) {
        pthread_mutex_lock(&lock);
        while (lane->next < 0)
            pthread_cond_wait(&lane->connected, &lock);
        int fd = lane->current = lane->next;
        lane->next = -1;
        pthread_mutex_unlock(&lock);
        if (write_all(fd, "APG2", 4))
            serve_apg2(lane - lanes, fd);
        pthread_mutex_lock(&lock);
        lane->current = -1;
        pthread_mutex_unlock(&lock);
        close(fd);
    }
}

static Lane *authenticate(int fd) {
    int on = 1;
    struct timeval handshake = {1, 0}, timeout = {5, 0};
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on) ||
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &handshake, sizeof handshake) ||
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof timeout))
        return NULL;
    unsigned char token[64];
    if (recv(fd, token, sizeof token, MSG_WAITALL) != sizeof token ||
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof timeout))
        return NULL;
    for (unsigned i = 0; i < count; ++i)
        if (!timingsafe_bcmp(token, lanes[i].encoder, sizeof token))
            return &lanes[i];
    return NULL;
}

static void *listen_loop(void *unused) {
    (void)unused;
    for (;;) {
        int client = accept(listener, NULL, NULL);
        if (client < 0 && errno == EINTR)
            continue;
        if (client < 0)
            break;
        Lane *lane = authenticate(client);
        if (!lane) {
            close(client);
            continue;
        }
        pthread_mutex_lock(&lock);
        if (lane->current >= 0)
            shutdown(lane->current, SHUT_RDWR);
        if (lane->next >= 0)
            close(lane->next);
        lane->next = client;
        pthread_cond_signal(&lane->connected);
        pthread_mutex_unlock(&lock);
    }
    return NULL;
}

static int inherited(const char *address) {
    int source = STDIN_FILENO;
    if (strcmp(address, "stdin")) {
        if (strncmp(address, "fd:", 3))
            return -1;
        char *end;
        long n = strtol(address + 3, &end, 10);
        if (*end || n < 3 || n > INT_MAX)
            return -1;
        source = (int)n;
    }
    struct sockaddr_in addr;
    socklen_t len = sizeof addr;
    int type = 0;
    socklen_t size = sizeof type;
    if (getsockname(source, (struct sockaddr *)&addr, &len) || addr.sin_family != AF_INET ||
        addr.sin_addr.s_addr != htonl(INADDR_LOOPBACK) ||
        getsockopt(source, SOL_SOCKET, SO_TYPE, &type, &size) || type != SOCK_STREAM || listen(source, 4))
        return -1;
    int fd = fcntl(source, F_DUPFD_CLOEXEC, 3);
    if (fd < 0)
        return -1;
    if (fcntl(fd, F_SETFL, 0) < 0) {
        close(fd);
        return -1;
    }
    if (source != STDIN_FILENO) {
        close(source);
        return fd;
    }
    int null = open("/dev/null", O_RDONLY);
    if (null < 0 || dup2(null, 0) < 0) {
        close(fd);
        fd = -1;
    }
    if (null >= 0)
        close(null);
    return fd;
}

static int valid(const char *secret) {
    return secret && strlen(secret) == 64 && strspn(secret, "0123456789abcdef") == 64;
}

static void start_once(void) {
    const char *address = getenv("APERTURE_HOST_ENCODER");
    if (!address)
        return;
    const char *suffix[APV_LANES] = {"", "_2", "_3"};
    for (unsigned i = 0; i < APV_LANES; ++i) {
        char name[32];
        snprintf(name, sizeof name, "APERTURE_ENCODER_KEY%s", suffix[i]);
        const char *encoder = getenv(name);
        snprintf(name, sizeof name, "APERTURE_BRIDGE_KEY%s", suffix[i]);
        const char *bridge = getenv(name);
        if (!encoder && !bridge)
            break;
        if (!valid(encoder) || !valid(bridge))
            return;
        for (unsigned j = 0; j < i; ++j)
            if (!memcmp(encoder, lanes[j].encoder, 64) || !memcmp(bridge, lanes[j].bridge, 64))
                return;
        Lane *lane = &lanes[i];
        memcpy(lane->encoder, encoder, 64);
        memcpy(lane->bridge, bridge, 64);
        lane->current = lane->next = -1;
        if (pthread_cond_init(&lane->connected, NULL))
            return;
        ++count;
        if (!strcmp(address, "stdin"))
            break;
    }
    if (!count)
        return;
    listener = inherited(address);
    if (listener < 0)
        return;
    pthread_t thread;
    for (unsigned i = 0; i < count; ++i) {
        if (pthread_create(&thread, NULL, worker, &lanes[i])) {
            close(listener);
            return;
        }
        pthread_detach(thread);
    }
    if (pthread_create(&thread, NULL, listen_loop, NULL)) {
        close(listener);
        return;
    }
    pthread_detach(thread);
    fprintf(stderr, "APG2 listening on loopback\n");
}

void apv_start(void) {
    static pthread_once_t once = PTHREAD_ONCE_INIT;
    pthread_once(&once, start_once);
}
