#include "rings.h"
#include <dispatch/dispatch.h>
#include <pthread.h>
#include <stdio.h>
#include <sys/time.h>

enum {
    RINGS = 16,
    KEPT = 2,
    // Those kept, and as many that an encoder still reads or the GPU draws.
    SURFACES = 4,
    // A source is often read again soon, by a viewer that comes back or at another quality.
    FORGOTTEN_AFTER_S = 30,
};

typedef struct {
    uint64_t generation;
    CVPixelBufferRef surface;
} Kept;

typedef struct {
    uint64_t source;
    uint64_t latest;
    uint64_t used;
    Kept kept[KEPT];
    CVPixelBufferPoolRef pool;
    int width, height;
} Ring;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t published = PTHREAD_COND_INITIALIZER;
static Ring rings[RINGS];

static uint64_t now(void) { return clock_gettime_nsec_np(CLOCK_MONOTONIC); }

static void clear(Ring *ring) {
    for (int i = 0; i < KEPT; ++i)
        CVPixelBufferRelease(ring->kept[i].surface);
    CVPixelBufferPoolRelease(ring->pool);
    *ring = (Ring){0};
}

static Ring *find(uint64_t source) {
    for (int i = 0; i < RINGS; ++i)
        if (rings[i].source == source)
            return &rings[i];
    return NULL;
}

static Ring *find_or_make(uint64_t source) {
    Ring *ring = find(source);
    if (ring)
        return ring;
    ring = &rings[0];
    for (int i = 1; i < RINGS; ++i)
        if (rings[i].used < ring->used)
            ring = &rings[i];
    clear(ring);
    ring->source = source;
    return ring;
}

static CFDictionaryRef dictionary(const void **keys, const void **values, int count) {
    return CFDictionaryCreate(NULL, keys, values, count, &kCFTypeDictionaryKeyCallBacks,
                              &kCFTypeDictionaryValueCallBacks);
}

static CFNumberRef number(int value) { return CFNumberCreate(NULL, kCFNumberIntType, &value); }

static CVPixelBufferPoolRef make_pool(int width, int height) {
    const void *keys[] = {kCVPixelBufferWidthKey,
                          kCVPixelBufferHeightKey,
                          kCVPixelBufferPixelFormatTypeKey,
                          kCVPixelBufferIOSurfacePropertiesKey,
                          kCVPixelBufferOpenGLCompatibilityKey,
                          kCVPixelBufferMetalCompatibilityKey};
    const void *values[] = {number(width),  number(height), number(kCVPixelFormatType_32BGRA),
                            dictionary(NULL, NULL, 0), kCFBooleanTrue, kCFBooleanTrue};
    CFDictionaryRef attributes = dictionary(keys, values, 6);
    for (int i = 0; i < 4; ++i)
        CFRelease(values[i]);
    CVPixelBufferPoolRef pool = NULL;
    CVPixelBufferPoolCreate(NULL, NULL, attributes, &pool);
    CFRelease(attributes);
    return pool;
}

static CVPixelBufferRef take_surface(CVPixelBufferPoolRef pool) {
    const void *key = kCVPixelBufferPoolAllocationThresholdKey, *value = number(SURFACES);
    CFDictionaryRef limit = dictionary(&key, &value, 1);
    CFRelease(value);
    CVPixelBufferRef surface = NULL;
    CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(NULL, pool, limit, &surface);
    CFRelease(limit);
    return surface;
}

CVPixelBufferRef rings_reserve(uint64_t source, int width, int height) {
    pthread_mutex_lock(&lock);
    Ring *ring = find_or_make(source);
    ring->used = now();
    if (!ring->pool || ring->width != width || ring->height != height) {
        CVPixelBufferPoolRelease(ring->pool);
        ring->pool = make_pool(width, height);
        ring->width = width;
        ring->height = height;
    }
    CVPixelBufferRef surface = ring->pool ? take_surface(ring->pool) : NULL;
    pthread_mutex_unlock(&lock);
    return surface;
}

void rings_publish(Texture texture, CVPixelBufferRef surface) {
    pthread_mutex_lock(&lock);
    Ring *ring = find_or_make(texture.source);
    ring->used = now();
    if (texture.generation > ring->latest) {
        ring->latest = texture.generation;
        if (surface) {
            Kept *oldest = &ring->kept[0];
            for (int i = 1; i < KEPT; ++i)
                if (ring->kept[i].generation < oldest->generation)
                    oldest = &ring->kept[i];
            CVPixelBufferRelease(oldest->surface);
            *oldest = (Kept){texture.generation, CVPixelBufferRetain(surface)};
        }
        pthread_cond_broadcast(&published);
    }
    pthread_mutex_unlock(&lock);
}

CVPixelBufferRef rings_take(Texture texture, uint32_t width, uint32_t height) {
    struct timeval t;
    gettimeofday(&t, NULL);
    long ns = t.tv_usec * 1000L + TEXTURE_WAIT_MS * 1000000L;
    struct timespec deadline = {t.tv_sec + ns / 1000000000L, ns % 1000000000L};
    pthread_mutex_lock(&lock);
    Ring *ring;
    while (!(ring = find(texture.source)) || ring->latest < texture.generation)
        if (pthread_cond_timedwait(&published, &lock, &deadline))
            break;
    CVPixelBufferRef surface = NULL;
    if ((ring = find(texture.source))) {
        ring->used = now();
        for (int i = 0; i < KEPT; ++i)
            if (ring->kept[i].generation == texture.generation)
                surface = ring->kept[i].surface;
    }
    if (surface && (CVPixelBufferGetWidth(surface) != width || CVPixelBufferGetHeight(surface) != height))
        surface = NULL;
    CVPixelBufferRetain(surface);
    pthread_mutex_unlock(&lock);
    return surface;
}

static void forget(void *unused) {
    (void)unused;
    pthread_mutex_lock(&lock);
    uint64_t before = now() - FORGOTTEN_AFTER_S * NSEC_PER_SEC;
    for (int i = 0; i < RINGS; ++i)
        if (rings[i].source && rings[i].used <= before)
            clear(&rings[i]);
    pthread_mutex_unlock(&lock);
}

void rings_leave(uint64_t source) {
    if (!source)
        return;
    pthread_mutex_lock(&lock);
    Ring *ring = find(source);
    if (ring) {
        ring->used = now();
        if (ring->pool)
            CVPixelBufferPoolFlush(ring->pool, kCVPixelBufferPoolFlushExcessBuffers);
    }
    pthread_mutex_unlock(&lock);
    dispatch_after_f(dispatch_time(DISPATCH_TIME_NOW, (FORGOTTEN_AFTER_S + 1) * NSEC_PER_SEC),
                     dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), NULL, forget);
}
