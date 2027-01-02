// Preloaded into an unpatched QEMU: QEMU never asks virglrenderer for video.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#define VIRGL_RENDERER_UNSTABLE_APIS
#include <virglrenderer.h>

static int open_render_node(void *cookie) {
    (void)cookie;
    const char *node = getenv("POC_RENDER_NODE");
    return open(node ? node : "/dev/dri/renderD128", O_RDWR | O_CLOEXEC);
}

int virgl_renderer_init(void *cookie, int flags, struct virgl_renderer_callbacks *cbs) {
    int (*real)(void *, int, struct virgl_renderer_callbacks *) = dlsym(RTLD_NEXT, "virgl_renderer_init");
    if (!cbs->get_drm_fd)
        cbs->get_drm_fd = open_render_node;
    fprintf(stderr, "video shim: flags %#x, callbacks version %d\n", flags, cbs->version);
    return real(cookie, flags | VIRGL_RENDERER_USE_VIDEO, cbs);
}
