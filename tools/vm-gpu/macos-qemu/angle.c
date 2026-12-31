#include <stdbool.h>
#include <stdlib.h>
#include <stdio.h>
#include <dlfcn.h>
#include <string.h>
#include <epoxy/gl.h>
extern void apv_start(void);
extern void apv_marker(GLenum, GLenum, GLuint, GLenum, GLsizei, const GLchar *);
__typeof__(epoxy_glDebugMessageInsertKHR) epoxy_glDebugMessageInsertKHR = apv_marker;
static bool (*has)(const char *);
static void *load(const char *lib) {
    void *h = dlopen(lib, RTLD_LOCAL | RTLD_NOW);
    if (!h) {
        fprintf(stderr, "%s\n", dlerror());
        abort();
    }
    return h;
}
#define ALIAS(fn) __typeof__(epoxy_##fn) epoxy_##fn
ALIAS(glTexStorage2DMultisample);
ALIAS(glTexStorage3DMultisample);
ALIAS(glTexImage2DMultisample);
ALIAS(glTexImage3DMultisample);
ALIAS(glGetMultisamplefv);
ALIAS(glSampleMaski);
#define BIND(fn, sym)                                                                                        \
    do {                                                                                                     \
        epoxy_##fn = dlsym(angle, #sym "ANGLE");                                                             \
        if (!epoxy_##fn)                                                                                     \
            abort();                                                                                         \
    } while (0)
__attribute__((constructor)) static void init(void) {
    void *angle = load("@loader_path/../opt/libangle/lib/libGLESv2.dylib");
    has = dlsym(load("@loader_path/../opt/libepoxy-angle/lib/libepoxy.0.dylib"), "epoxy_has_gl_extension");
    if (!has)
        abort();
    BIND(glTexStorage2DMultisample, glTexStorage2DMultisample);
    BIND(glTexStorage3DMultisample, glTexStorage3DMultisample);
    BIND(glTexImage2DMultisample, glTexStorage2DMultisample);
    BIND(glTexImage3DMultisample, glTexStorage3DMultisample);
    BIND(glGetMultisamplefv, glGetMultisamplefv);
    BIND(glSampleMaski, glSampleMaski);
    apv_start();
}

// VirGL checks the desktop names before using multisample storage on GLES.
bool epoxy_has_gl_extension(const char *name) {
    if (!strcmp(name, "GL_ARB_texture_multisample") || !strcmp(name, "GL_ARB_texture_storage_multisample")) {
        return has("GL_ANGLE_texture_multisample");
    }
    return has(name);
}