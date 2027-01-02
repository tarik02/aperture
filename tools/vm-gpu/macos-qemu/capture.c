#include "encoder.h"
#include "rings.h"
#include "server.h"
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <EGL/eglext_angle.h>
#include <GLES3/gl31.h>
#include <GLES2/gl2ext.h>
#include <virgl/virglrenderer.h>

// What GL kept from VirGL's own commands. Bounded, as a lost context may answer without end.
static void forget_errors(void) {
    for (int i = 0; i < 16 && glGetError() != GL_NO_ERROR; ++i) {
    }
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
    forget_errors();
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

static void apv_marker(const void *owner, const char *message, size_t length, uint32_t framebuffer,
                       unsigned width, unsigned height) {
    (void)owner;
    const char *key = server_texture_key();
    Texture texture;
    if (!key || !read_marker(message, length, key, &texture))
        return;
    int w = (int)(width & ~1u), h = (int)(height & ~1u);
    if (!framebuffer || w < 2 || h < 2 || w > LONGEST_SIDE || h > LONGEST_SIDE)
        return;
    CVPixelBufferRef surface = rings_reserve(texture.source, w, h);
    bool copied = surface && copy(eglGetCurrentDisplay(), surface, framebuffer, w, h);
    rings_publish(texture, copied ? surface : NULL);
    CVPixelBufferRelease(surface);
}

void apv_bridge_init(void) {
    apv_keep_awake();
    virgl_renderer_set_apv_callbacks(apv_marker, NULL);
    server_start();
}
