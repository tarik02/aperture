// Draws numbered frames into GBM buffers with GLES and encodes them as Aperture's runner does:
// the DMA-BUF into `vapostproc ! <encoder>`, one frame in, one frame out. With -bridge 1 they go
// to the host's encoder instead, as Aperture's textures do (../../encode/README.md), for which
// the environment has BRIDGE=<port>:<encoder key>:<texture key>.
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <GLES2/gl2ext.h>
#include <arpa/inet.h>
#include <drm_fourcc.h>
#include <fcntl.h>
#include <gbm.h>
#include <gst/allocators/gstdmabuf.h>
#include <gst/app/app.h>
#include <gst/video/video.h>
#include <math.h>
#include <netinet/tcp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define BUFFERS 4
#define die(...) (fprintf(stderr, __VA_ARGS__), fputc('\n', stderr), exit(1))

static int width = 1920, height = 1080, frames = 600, warmup = 60, kbit, fps, key_every, draw_only, load = 1;
static int change_at, change_to, linear, buffers = BUFFERS, bridge;
static double seconds;
static const char *encoder = "vah264lpenc", *out, *node = "/dev/dri/renderD128", *name = "one";

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

static const char *VS = "#version 300 es\nvoid main(){vec2 p=vec2(gl_VertexID%2,gl_VertexID/2)*4.-1.;gl_Position=vec4(p,0,1);}";
// Moving waves and a scrolling grid; the lowest 48 rows carry the frame number, 24 bits of 32 px.
static const char *FS =
    "#version 300 es\nprecision highp float;out vec4 c;uniform float t;uniform int n,load;uniform vec2 size;"
    "void main(){vec2 p=gl_FragCoord.xy;vec2 q=p/size.y*8.;vec3 v=vec3(0);"
    "for(int i=0;i<load;i++){float f=float(i);v+=.5+.5*vec3(sin(q.x*3.+t+f),sin(q.y*4.-t*1.3+f),sin((q.x+q.y)*2.+t*.7+f));}"
    "v/=float(load);ivec2 g=ivec2(p+vec2(t*60.,0))%64;if(g.x<2||g.y<2)v=vec3(1)-v;"
    "if(p.y<48.){int b=int(p.x)/32;v=b<24&&((n>>b)&1)==1?vec3(1):vec3(0);}c=vec4(v,1);}";

static GLuint shader(GLenum kind, const char *text) {
    GLuint s = glCreateShader(kind);
    glShaderSource(s, 1, &text, NULL);
    glCompileShader(s);
    GLint ok;
    glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    char log[999];
    if (!ok) {
        glGetShaderInfoLog(s, sizeof log, NULL, log);
        die("shader: %s", log);
    }
    return s;
}

// As the runner's frame_layouts(): what vapostproc takes for XB24.
static int layouts(uint64_t *list, int max) {
    GstElementFactory *f = gst_element_factory_find("vapostproc");
    if (!f)
        die("no vapostproc");
    f = GST_ELEMENT_FACTORY(gst_plugin_feature_load(GST_PLUGIN_FEATURE(f)));
    int count = 0;
    for (const GList *l = gst_element_factory_get_static_pad_templates(f); l; l = l->next) {
        GstStaticPadTemplate *t = l->data;
        if (t->direction != GST_PAD_SINK)
            continue;
        GstCaps *caps = gst_static_pad_template_get_caps(t);
        for (guint i = 0; i < gst_caps_get_size(caps); i++) {
            const GValue *v = gst_structure_get_value(gst_caps_get_structure(caps, i), "drm-format");
            if (!v)
                continue;
            guint n = GST_VALUE_HOLDS_LIST(v) ? gst_value_list_get_size(v) : 1;
            for (guint j = 0; j < n; j++) {
                const char *s = g_value_get_string(GST_VALUE_HOLDS_LIST(v) ? gst_value_list_get_value(v, j) : v);
                if (!strncmp(s, "XB24", 4) && count < max)
                    list[count++] = s[4] ? strtoull(s + 5, NULL, 16) : 0;
            }
        }
    }
    return count;
}

static int compare(const void *a, const void *b) {
    double d = *(double *)a - *(double *)b;
    return d < 0 ? -1 : d > 0;
}
static void spread(const char *what, double *v, int n) {
    if (!n)
        return;
    double sum = 0;
    for (int i = 0; i < n; i++)
        sum += v[i];
    qsort(v, n, sizeof *v, compare);
    printf("\"%s\":{\"mean\":%.2f,\"p50\":%.2f,\"p95\":%.2f,\"p99\":%.2f,\"max\":%.2f},", what, sum / n, v[n / 2],
           v[n * 95 / 100], v[n * 99 / 100], v[n - 1]);
}

static int server;
static uint64_t source;
static char texture_key[65];
static unsigned char packet[16 << 20];

static void bridge_io(int reads, void *data, size_t size) {
    for (char *at = data; size;) {
        ssize_t n = reads ? recv(server, at, size, 0) : send(server, at, size, 0);
        if (n <= 0)
            die("the host's encoder is gone");
        at += n, size -= n;
    }
}

static void bridge_open(void) {
    char key[65], hello[4];
    int port, on = 1;
    if (!getenv("BRIDGE") || sscanf(getenv("BRIDGE"), "%d:%64[0-9a-f]:%64[0-9a-f]", &port, key, texture_key) != 3)
        die("no BRIDGE");
    struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = inet_addr("10.0.2.2")};
    server = socket(AF_INET, SOCK_STREAM, 0);
    setsockopt(server, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
    if (connect(server, (struct sockaddr *)&at, sizeof at))
        die("no host encoder");
    bridge_io(0, key, 64);
    bridge_io(1, hello, 4);
    FILE *random = fopen("/dev/urandom", "rb");
    if (memcmp(hello, "APG3", 4) || !random || fread(&source, 8, 1, random) != 1)
        die("not APG3");
    fclose(random);
}

static void bridge_mark(uint64_t generation) {
    static PFNGLDEBUGMESSAGEINSERTKHRPROC insert;
    char marker[128];
    if (!insert)
        insert = (void *)eglGetProcAddress("glDebugMessageInsertKHR");
    int length = snprintf(marker, sizeof marker, "APV2:%s:%016lx:%016lx", texture_key, (long)source, (long)generation);
    glDisable(GL_DEBUG_OUTPUT_KHR);
    insert(GL_DEBUG_SOURCE_APPLICATION_KHR, GL_DEBUG_TYPE_MARKER_KHR, 1, GL_DEBUG_SEVERITY_NOTIFICATION_KHR, length, marker);
    glFlush();
}

static void bridge_ask(uint64_t generation, int key) {
    uint32_t ask[9] = {htonl(width), htonl(height), htonl(fps ? fps : 60), htonl(kbit), htonl(key),
                       htonl(source >> 32), htonl((uint32_t)source), htonl(generation >> 32), htonl((uint32_t)generation)};
    bridge_io(0, ask, sizeof ask);
}

static unsigned bridge_answer(void) {
    uint32_t size;
    bridge_io(1, &size, 4);
    size = ntohl(size);
    if (size > sizeof packet)
        die("a picture of %u bytes", size);
    bridge_io(1, packet, size);
    return size;
}

int main(int argc, char **argv) {
    gst_init(&argc, &argv);
    for (int i = 1; i + 1 < argc; i += 2) {
        const char *k = argv[i], *v = argv[i + 1];
        if (!strcmp(k, "-w")) width = atoi(v);
        else if (!strcmp(k, "-h")) height = atoi(v);
        else if (!strcmp(k, "-n")) frames = atoi(v);
        else if (!strcmp(k, "-t")) seconds = atof(v);
        else if (!strcmp(k, "-e")) encoder = v;
        else if (!strcmp(k, "-b")) kbit = atoi(v);
        else if (!strcmp(k, "-f")) fps = atoi(v);
        else if (!strcmp(k, "-k")) key_every = atoi(v);
        else if (!strcmp(k, "-o")) out = v;
        else if (!strcmp(k, "-d")) node = v;
        else if (!strcmp(k, "-name")) name = v;
        else if (!strcmp(k, "-load")) load = atoi(v);
        else if (!strcmp(k, "-draw")) draw_only = atoi(v);
        else if (!strcmp(k, "-linear")) linear = atoi(v);
        else if (!strcmp(k, "-bridge")) bridge = atoi(v);
        else if (!strcmp(k, "-buffers")) buffers = atoi(v) < BUFFERS ? atoi(v) : BUFFERS;
        else if (!strcmp(k, "-change")) sscanf(v, "%d,%d", &change_at, &change_to);
        else die("unknown %s", k);
    }
    int fd = open(node, O_RDWR | O_CLOEXEC);
    struct gbm_device *gbm = gbm_create_device(fd);
    if (!gbm)
        die("no gbm on %s", node);
    EGLDisplay d = eglGetPlatformDisplay(EGL_PLATFORM_GBM_KHR, gbm, NULL);
    if (!eglInitialize(d, NULL, NULL) || !eglBindAPI(EGL_OPENGL_ES_API))
        die("no EGL");
    EGLint want[] = {EGL_CONTEXT_MAJOR_VERSION, 3, EGL_NONE};
    EGLContext ctx = eglCreateContext(d, EGL_NO_CONFIG_KHR, EGL_NO_CONTEXT, want);
    if (!eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx))
        die("no context");
    fprintf(stderr, "GL: %s\n", glGetString(GL_RENDERER));

    uint64_t mods[64];
    int count = draw_only || bridge ? 0 : layouts(mods, 64);
    if (linear)
        mods[0] = 0, count = 1;
    PFNEGLCREATEIMAGEKHRPROC image = (void *)eglGetProcAddress("eglCreateImageKHR");
    PFNGLEGLIMAGETARGETTEXTURE2DOESPROC target = (void *)eglGetProcAddress("glEGLImageTargetTexture2DOES");
    struct gbm_bo *bo[BUFFERS];
    GLuint tex[BUFFERS], fbo[BUFFERS];
    for (int i = 0; i < BUFFERS; i++) {
        bo[i] = count ? gbm_bo_create_with_modifiers2(gbm, width, height, GBM_FORMAT_XBGR8888, mods, count, GBM_BO_USE_RENDERING) : NULL;
        if (!bo[i] && !count)
            bo[i] = gbm_bo_create(gbm, width, height, GBM_FORMAT_XBGR8888, GBM_BO_USE_RENDERING);
        if (!bo[i])
            die("no buffer with %d layouts", count);
        uint64_t m = gbm_bo_get_modifier(bo[i]);
        int planes = gbm_bo_get_plane_count(bo[i]), fds[4], a = 0;
        EGLint at[64] = {EGL_WIDTH, width, EGL_HEIGHT, height, EGL_LINUX_DRM_FOURCC_EXT, GBM_FORMAT_XBGR8888};
        a = 6;
        static const EGLint key[4][5] = {
            {EGL_DMA_BUF_PLANE0_FD_EXT, EGL_DMA_BUF_PLANE0_OFFSET_EXT, EGL_DMA_BUF_PLANE0_PITCH_EXT, EGL_DMA_BUF_PLANE0_MODIFIER_LO_EXT, EGL_DMA_BUF_PLANE0_MODIFIER_HI_EXT},
            {EGL_DMA_BUF_PLANE1_FD_EXT, EGL_DMA_BUF_PLANE1_OFFSET_EXT, EGL_DMA_BUF_PLANE1_PITCH_EXT, EGL_DMA_BUF_PLANE1_MODIFIER_LO_EXT, EGL_DMA_BUF_PLANE1_MODIFIER_HI_EXT},
            {EGL_DMA_BUF_PLANE2_FD_EXT, EGL_DMA_BUF_PLANE2_OFFSET_EXT, EGL_DMA_BUF_PLANE2_PITCH_EXT, EGL_DMA_BUF_PLANE2_MODIFIER_LO_EXT, EGL_DMA_BUF_PLANE2_MODIFIER_HI_EXT},
            {EGL_DMA_BUF_PLANE3_FD_EXT, EGL_DMA_BUF_PLANE3_OFFSET_EXT, EGL_DMA_BUF_PLANE3_PITCH_EXT, EGL_DMA_BUF_PLANE3_MODIFIER_LO_EXT, EGL_DMA_BUF_PLANE3_MODIFIER_HI_EXT}};
        for (int p = 0; p < planes; p++) {
            fds[p] = gbm_bo_get_fd_for_plane(bo[i], p);
            EGLint v[5] = {fds[p], gbm_bo_get_offset(bo[i], p), gbm_bo_get_stride_for_plane(bo[i], p), (EGLint)m, (EGLint)(m >> 32)};
            for (int j = 0; j < (m == DRM_FORMAT_MOD_INVALID ? 3 : 5); j++)
                at[a++] = key[p][j], at[a++] = v[j];
        }
        at[a] = EGL_NONE;
        EGLImageKHR im = image(d, EGL_NO_CONTEXT, EGL_LINUX_DMA_BUF_EXT, NULL, at);
        if (!im)
            die("no image: %x", eglGetError());
        for (int p = 0; p < planes; p++)
            close(fds[p]);
        glGenTextures(1, tex + i);
        glBindTexture(GL_TEXTURE_2D, tex[i]);
        target(GL_TEXTURE_2D, im);
        glGenFramebuffers(1, fbo + i);
        glBindFramebuffer(GL_FRAMEBUFFER, fbo[i]);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex[i], 0);
        if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE)
            die("framebuffer");
    }
    uint64_t mod = gbm_bo_get_modifier(bo[0]);
    int planes = gbm_bo_get_plane_count(bo[0]);
    fprintf(stderr, "buffers: %d layouts offered, took %#lx, %d planes, stride %u\n", count, (long)mod, planes, gbm_bo_get_stride(bo[0]));
    GLuint prog = glCreateProgram();
    glAttachShader(prog, shader(GL_VERTEX_SHADER, VS));
    glAttachShader(prog, shader(GL_FRAGMENT_SHADER, FS));
    glLinkProgram(prog);
    glUseProgram(prog);
    glViewport(0, 0, width, height);
    glUniform2f(glGetUniformLocation(prog, "size"), width, height);
    glUniform1i(glGetUniformLocation(prog, "load"), load);
    GLint ut = glGetUniformLocation(prog, "t"), un = glGetUniformLocation(prog, "n");

    GstElement *pipe = NULL, *src = NULL, *sink = NULL, *enc = NULL;
    if (bridge)
        bridge_open();
    else if (!draw_only) {
        char rate[99], text[999], caps[300], format[40];
        if (kbit)
            snprintf(rate, sizeof rate, "rate-control=cbr bitrate=%d", kbit);
        else
            snprintf(rate, sizeof rate, "rate-control=cqp qpi=22 qpp=24");
        snprintf(text, sizeof text,
                 "appsrc name=src is-live=true format=time ! vapostproc ! %s name=enc %s b-frames=0 target-usage=7 ! "
                 "video/x-h264,profile=constrained-baseline,stream-format=byte-stream,alignment=au ! "
                 "h264parse config-interval=-1 ! appsink name=sink sync=false", encoder, rate);
        GError *e = NULL;
        pipe = gst_parse_launch(text, &e);
        if (e)
            die("%s", e->message);
        src = gst_bin_get_by_name(GST_BIN(pipe), "src");
        sink = gst_bin_get_by_name(GST_BIN(pipe), "sink");
        enc = gst_bin_get_by_name(GST_BIN(pipe), "enc");
        if (mod && mod != DRM_FORMAT_MOD_INVALID)
            snprintf(format, sizeof format, "XB24:%#018lx", (long)mod);
        else
            strcpy(format, "XB24");
        snprintf(caps, sizeof caps, "video/x-raw(memory:DMABuf),format=DMA_DRM,drm-format=%s,width=%d,height=%d,framerate=%d/1", format, width, height, fps ? fps : 60);
        gst_app_src_set_caps(GST_APP_SRC(src), gst_caps_from_string(caps));
        gst_element_set_state(pipe, GST_STATE_PLAYING);
    }
    FILE *file = out ? fopen(out, "wb") : NULL;
    GstAllocator *alloc = gst_dmabuf_allocator_new();
    int room = seconds ? 200000 : frames;
    double *draw = calloc(room, 8), *encode = calloc(room, 8), *whole = calloc(room, 8);
    double begin = 0, due = 0, first_half = 0, second_half = 0;
    int asked = 0, got = 0, unasked = 0, measured = 0, late = 0, missed = 0;
    size_t bytes = 0;
    for (int i = 0;; i++) {
        double t0 = now();
        if (i == warmup)
            begin = t0;
        if (i >= warmup && (seconds ? t0 - begin >= seconds * 1e3 : i - warmup >= frames))
            break;
        if (fps) {
            if (!due)
                due = t0;
            due += 1000. / fps;
            if (due > t0)
                usleep((due - t0) * 1e3);
            else if (t0 - due > 1000. / fps)
                late++, due = t0;
            t0 = now();
        }
        int b = i % buffers;
        glBindFramebuffer(GL_FRAMEBUFFER, fbo[b]);
        glUniform1f(ut, i / 60.f);
        glUniform1i(un, i);
        glDrawArrays(GL_TRIANGLES, 0, 3);
        if (bridge)
            bridge_mark(i + 1);
        // The compositor waits for its fence before it hands a frame on.
        GLsync fence = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
        glClientWaitSync(fence, GL_SYNC_FLUSH_COMMANDS_BIT, 1000000000);
        glDeleteSync(fence);
        double t1 = now(), t2 = t1;
        int key = key_every && i % key_every == 0;
        if (bridge) {
            if (change_at && i == change_at + warmup)
                kbit = change_to;
            bridge_ask(i + 1, key || i == 0);
            unsigned size = bridge_answer();
            t2 = now();
            int is = 0;
            for (unsigned at = 0; at + 4 < size && !is; at++)
                is = !packet[at] && !packet[at + 1] && packet[at + 2] == 1 && (packet[at + 3] & 31) == 5;
            missed += !size;
            if (file)
                fwrite(packet, 1, size, file);
            if (i >= warmup) {
                bytes += size;
                if (change_at)
                    *(i < warmup + change_at ? &first_half : &second_half) += size;
                asked += key;
                got += key && is;
                unasked += !key && is;
            }
        } else if (!draw_only) {
            GstBuffer *buf = gst_buffer_new();
            gsize offsets[4] = {0};
            gint strides[4] = {0};
            for (int p = 0; p < planes; p++) {
                int plane = gbm_bo_get_fd_for_plane(bo[b], p);
                off_t length = lseek(plane, 0, SEEK_END);
                offsets[p] = gst_buffer_get_size(buf) + gbm_bo_get_offset(bo[b], p);
                strides[p] = gbm_bo_get_stride_for_plane(bo[b], p);
                gst_buffer_append_memory(buf, gst_dmabuf_allocator_alloc(alloc, plane, length));
            }
            gst_buffer_add_video_meta_full(buf, 0, GST_VIDEO_FORMAT_DMA_DRM, width, height, planes, offsets, strides);
            GST_BUFFER_PTS(buf) = (guint64)i * GST_SECOND / (fps ? fps : 60);
            if (change_at && i == change_at + warmup)
                g_object_set(enc, "bitrate", change_to, NULL);
            if (key)
                gst_element_send_event(src, gst_video_event_new_downstream_force_key_unit(GST_CLOCK_TIME_NONE, GST_CLOCK_TIME_NONE, GST_CLOCK_TIME_NONE, TRUE, 0));
            gst_app_src_push_buffer(GST_APP_SRC(src), buf);
            GstSample *s = gst_app_sink_try_pull_sample(GST_APP_SINK(sink), 5 * GST_SECOND);
            if (!s) {
                GstMessage *m = gst_bus_pop_filtered(GST_ELEMENT_BUS(pipe), GST_MESSAGE_ERROR);
                GError *e = NULL;
                char *more = NULL;
                if (m)
                    gst_message_parse_error(m, &e, &more);
                die("no frame %d: %s %s", i, e ? e->message : "", more ? more : "");
            }
            t2 = now();
            GstBuffer *o = gst_sample_get_buffer(s);
            GstMapInfo map;
            gst_buffer_map(o, &map, GST_MAP_READ);
            if (file)
                fwrite(map.data, 1, map.size, file);
            int is = !GST_BUFFER_FLAG_IS_SET(o, GST_BUFFER_FLAG_DELTA_UNIT);
            if (i >= warmup) {
                bytes += map.size;
                if (change_at)
                    *(i < warmup + change_at ? &first_half : &second_half) += map.size;
                asked += key;
                got += key && is;
                unasked += !key && is;
            }
            gst_buffer_unmap(o, &map);
            gst_sample_unref(s);
        }
        if (i >= warmup && measured < room)
            draw[measured] = t1 - t0, encode[measured] = t2 - t1, whole[measured++] = t2 - t0;
    }
    double took = now() - begin;
    printf("{\"name\":\"%s\",\"size\":\"%dx%d\",\"encoder\":\"%s\",\"kbit\":%d,\"frames\":%d,\"fps\":%.2f,\"late\":%d,\"missed\":%d,", name, width, height, draw_only ? "none" : bridge ? "bridge" : encoder, kbit, measured, measured / took * 1e3, late, missed);
    spread("draw_ms", draw, measured);
    if (!draw_only)
        spread("encode_ms", encode, measured);
    spread("frame_ms", whole, measured);
    int r = fps ? fps : 60;
    if (change_at)
        printf("\"mbit_before\":%.2f,\"mbit_after\":%.2f,", first_half * 8 * r / change_at / 1e6, second_half * 8 * r / (measured - change_at) / 1e6);
    printf("\"mbit\":%.2f,\"keys\":{\"asked\":%d,\"given\":%d,\"unasked\":%d}}\n", measured ? bytes * 8. * r / measured / 1e6 : 0, asked, got, unasked);
    if (pipe)
        gst_element_set_state(pipe, GST_STATE_NULL);
    return 0;
}
