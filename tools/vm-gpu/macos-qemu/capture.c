#include <CoreVideo/CoreVideo.h>
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <EGL/eglext_angle.h>
#include <GLES3/gl31.h>
#include <GLES2/gl2ext.h>
#include <stdint.h>
#include <stdio.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include "sink.h"

typedef struct {
    CVPixelBufferPoolRef pool;
    int width, height;
} CapturePool;

static CapturePool pools[APV_LANES];
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static CFDictionaryRef limit;

static CFNumberRef number(int value) { return CFNumberCreate(NULL, kCFNumberIntType, &value); }

static CFDictionaryRef dict(const void **keys, const void **values, int count) {
    return CFDictionaryCreate(NULL, keys, values, count, &kCFTypeDictionaryKeyCallBacks,
                              &kCFTypeDictionaryValueCallBacks);
}

static CVPixelBufferRef allocate(CapturePool *c, int w, int h) {
    if (!c->pool || c->width != w || c->height != h) {
        if (c->pool)
            CVPixelBufferPoolRelease(c->pool);
        c->pool = NULL;
        if (!limit) {
            const void *key = kCVPixelBufferPoolAllocationThresholdKey, *value = number(3);
            limit = dict(&key, &value, 1);
            CFRelease(value);
        }
        const void *keys[] = {kCVPixelBufferWidthKey,
                              kCVPixelBufferHeightKey,
                              kCVPixelBufferPixelFormatTypeKey,
                              kCVPixelBufferIOSurfacePropertiesKey,
                              kCVPixelBufferOpenGLCompatibilityKey,
                              kCVPixelBufferMetalCompatibilityKey};
        const void *values[] = {number(w),           number(h),      number(kCVPixelFormatType_32BGRA),
                                dict(NULL, NULL, 0), kCFBooleanTrue, kCFBooleanTrue};
        CFDictionaryRef props = dict(keys, values, 6);
        for (int i = 0; i < 4; ++i)
            CFRelease(values[i]);
        CVReturn status = CVPixelBufferPoolCreate(NULL, NULL, props, &c->pool);
        CFRelease(props);
        if (status)
            return NULL;
        c->width = w;
        c->height = h;
        fprintf(stderr, "APV IOSurface %dx%d\n", w, h);
    }
    CVPixelBufferRef pixels = NULL;
    CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(NULL, c->pool, limit, &pixels);
    return pixels;
}

void apv_trim(unsigned lane) {
    pthread_mutex_lock(&lock);
    if (pools[lane].pool)
        CVPixelBufferPoolFlush(pools[lane].pool, kCVPixelBufferPoolFlushExcessBuffers);
    pthread_mutex_unlock(&lock);
}

static int copy(EGLDisplay d, CVPixelBufferRef pixels, GLuint source, int width, int height) {
    EGLConfig config;
    EGLint count, bind;
    EGLint choose[] = {EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT, EGL_NONE};
    if (!eglChooseConfig(d, choose, &config, 1, &count) || !count ||
        !eglGetConfigAttrib(d, config, EGL_BIND_TO_TEXTURE_TARGET_ANGLE, &bind))
        return 0;
    GLenum target = bind == EGL_TEXTURE_2D ? GL_TEXTURE_2D : GL_TEXTURE_RECTANGLE_ANGLE;
    GLenum binding = bind == EGL_TEXTURE_2D ? GL_TEXTURE_BINDING_2D : GL_TEXTURE_BINDING_RECTANGLE_ANGLE;
    EGLint params[] = {EGL_WIDTH,
                       width,
                       EGL_HEIGHT,
                       height,
                       EGL_IOSURFACE_PLANE_ANGLE,
                       0,
                       EGL_TEXTURE_TARGET,
                       bind,
                       EGL_TEXTURE_FORMAT,
                       EGL_TEXTURE_RGBA,
                       EGL_TEXTURE_INTERNAL_FORMAT_ANGLE,
                       GL_BGRA_EXT,
                       EGL_TEXTURE_TYPE_ANGLE,
                       GL_UNSIGNED_BYTE,
                       EGL_NONE};
    EGLSurface surface = eglCreatePbufferFromClientBuffer(d, EGL_IOSURFACE_ANGLE,
                                                          CVPixelBufferGetIOSurface(pixels), config, params);
    if (!surface)
        return 0;
    GLint saved, read;
    glGetIntegerv(binding, &saved);
    glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
    GLuint texture, fbo;
    glGenTextures(1, &texture);
    glBindTexture(target, texture);
    int ok = 0;
    if (eglBindTexImage(d, surface, EGL_BACK_BUFFER)) {
        glGenFramebuffers(1, &fbo);
        glBindFramebuffer(GL_DRAW_FRAMEBUFFER, fbo);
        glFramebufferTexture2D(GL_DRAW_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, target, texture, 0);
        if (glCheckFramebufferStatus(GL_DRAW_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE) {
            GLboolean scissor = glIsEnabled(GL_SCISSOR_TEST);
            if (scissor)
                glDisable(GL_SCISSOR_TEST);
            glBindFramebuffer(GL_READ_FRAMEBUFFER, source);
            GLint buffer;
            glGetIntegerv(GL_READ_BUFFER, &buffer);
            glReadBuffer(GL_COLOR_ATTACHMENT0);
            glBlitFramebuffer(0, 0, width, height, 0, 0, width, height, GL_COLOR_BUFFER_BIT, GL_NEAREST);
            glFinish();
            glReadBuffer(buffer);
            glBindFramebuffer(GL_READ_FRAMEBUFFER, read);
            if (scissor)
                glEnable(GL_SCISSOR_TEST);
            ok = glGetError() == GL_NO_ERROR;
        }
        glBindFramebuffer(GL_DRAW_FRAMEBUFFER, source);
        glDeleteFramebuffers(1, &fbo);
        eglReleaseTexImage(d, surface, EGL_BACK_BUFFER);
    }
    glBindTexture(target, saved);
    glDeleteTextures(1, &texture);
    eglDestroySurface(d, surface);
    return ok;
}

void apv_marker(GLenum source, GLenum type, GLuint id, GLenum severity, GLsizei length,
                const GLchar *message) {
    if (length < 5 || memcmp(message, "APV1:", 5)) {
        glDebugMessageInsertKHR(source, type, id, severity, length, message);
        return;
    }
    if (length != 86 || message[69] != ':')
        return;
    int lane = apv_lane(message + 5);
    if (lane < 0)
        return;
    uint64_t generation = 0;
    for (int i = 70; i < 86; ++i) {
        char c = message[i];
        int digit = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
        if (digit < 0)
            return;
        generation = generation * 16 + digit;
    }
    GLint viewport[4], fbo;
    glGetIntegerv(GL_VIEWPORT, viewport);
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &fbo);
    int w = viewport[2] & ~1, h = viewport[3] & ~1;
    if (!generation || !fbo || w < 2 || h < 2 || w > 4096 || h > 4096)
        return;
    pthread_mutex_lock(&lock);
    CVPixelBufferRef pixels = allocate(&pools[lane], w, h);
    pthread_mutex_unlock(&lock);
    if (!pixels)
        return;
    if (copy(eglGetCurrentDisplay(), pixels, fbo, w, h))
        apv_publish(lane, generation, pixels);
    CVPixelBufferRelease(pixels);
}
