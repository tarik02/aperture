#include "rings.h"
#include "server.h"
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <EGL/eglext_angle.h>
#include <GLES3/gl31.h>
#include <GLES2/gl2ext.h>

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

void apv_marker(GLenum source, GLenum type, GLuint id, GLenum severity, GLsizei length,
                const GLchar *message) {
    size_t size = length < 0 ? strlen(message) : (size_t)length;
    if (!is_marker(message, size)) {
        glDebugMessageInsertKHR(source, type, id, severity, length, message);
        return;
    }
    const char *key = server_texture_key();
    Texture texture;
    if (!key || !read_marker(message, size, key, &texture))
        return;
    GLint viewport[4], framebuffer;
    glGetIntegerv(GL_VIEWPORT, viewport);
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &framebuffer);
    int width = viewport[2] & ~1, height = viewport[3] & ~1;
    if (!framebuffer || width < 2 || height < 2 || width > LONGEST_SIDE || height > LONGEST_SIDE)
        return;
    CVPixelBufferRef surface = rings_reserve(texture.source, width, height);
    bool copied = surface && copy(eglGetCurrentDisplay(), surface, framebuffer, width, height);
    rings_publish(texture, copied ? surface : NULL);
    CVPixelBufferRelease(surface);
}
