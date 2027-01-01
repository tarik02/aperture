#define WIN32_LEAN_AND_MEAN
#include "bridge.h"
#include <epoxy/gl.h>
#include <GL/wglext.h>
#include <stdlib.h>

struct apv_gpu;
void apv_marker(struct apv_gpu **owner, const char *msg, GLuint source, unsigned width, unsigned height);
void apv_destroy(struct apv_gpu *gpu);

typedef struct {
    unsigned char key[65];
    Bridge bridge;
    struct apv_gpu *active;
    LONG instance;
    LONG64 last;
    int failed;
} Lane;

struct apv_gpu {
    Lane *lane;
    ID3D11Device *device;
    ID3D11DeviceContext *context;
    ID3D11Texture2D *texture;
    HANDLE interop, object;
    GLuint target, fbo;
    unsigned width, height;
    PFNWGLDXCLOSEDEVICENVPROC close;
    PFNWGLDXOPENDEVICENVPROC open;
    PFNWGLDXREGISTEROBJECTNVPROC attach;
    PFNWGLDXUNREGISTEROBJECTNVPROC detach;
    PFNWGLDXLOCKOBJECTSNVPROC lock;
    PFNWGLDXUNLOCKOBJECTSNVPROC unlock;
};

#define CHECK(op) do { HRESULT hr_ = (op); if (FAILED(hr_)) { fprintf(stderr, "APV %s failed: %lx\n", #op, (unsigned long)hr_); return 0; } } while (0)

static int init_gpu(struct apv_gpu *gpu) {
    gpu->close = (PFNWGLDXCLOSEDEVICENVPROC)wglGetProcAddress("wglDXCloseDeviceNV");
    gpu->open = (PFNWGLDXOPENDEVICENVPROC)wglGetProcAddress("wglDXOpenDeviceNV");
    gpu->attach = (PFNWGLDXREGISTEROBJECTNVPROC)wglGetProcAddress("wglDXRegisterObjectNV");
    gpu->detach = (PFNWGLDXUNREGISTEROBJECTNVPROC)wglGetProcAddress("wglDXUnregisterObjectNV");
    gpu->lock = (PFNWGLDXLOCKOBJECTSNVPROC)wglGetProcAddress("wglDXLockObjectsNV");
    gpu->unlock = (PFNWGLDXUNLOCKOBJECTSNVPROC)wglGetProcAddress("wglDXUnlockObjectsNV");
    if (!gpu->open || !gpu->close || !gpu->attach || !gpu->detach || !gpu->lock || !gpu->unlock) return 0;
    IDXGIFactory1 *factory;
    CHECK(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory));
    IDXGIAdapter1 *adapter;
    for (UINT i = 0; SUCCEEDED(IDXGIFactory1_EnumAdapters1(factory, i, &adapter)); ++i) {
        DXGI_ADAPTER_DESC1 desc;
        if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &desc)) && desc.VendorId == 0x10de && !(desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) {
            D3D11CreateDevice((IDXGIAdapter *)adapter, D3D_DRIVER_TYPE_UNKNOWN, NULL, 0, NULL, 0,
                               D3D11_SDK_VERSION, &gpu->device, NULL, &gpu->context);
        }
        IDXGIAdapter1_Release(adapter);
        if (gpu->device) break;
    }
    IDXGIFactory1_Release(factory);
    if (!gpu->device) return 0;
    gpu->interop = gpu->open(gpu->device);
    return gpu->interop != NULL;
}

static void invalidate(Lane *lane) {
    for (unsigned i = 0; i < SLOTS; ++i) {
        InterlockedExchange64(&lane->bridge.ring->entries[i].generation, 0);
        clear_slot(&lane->bridge.slots[i]);
    }
}

static int release_target(struct apv_gpu *gpu) {
    int ok = !gpu->object || gpu->detach(gpu->interop, gpu->object);
    if (gpu->fbo) glDeleteFramebuffers(1, &gpu->fbo);
    if (gpu->target) glDeleteTextures(1, &gpu->target);
    if (gpu->texture) ID3D11Texture2D_Release(gpu->texture);
    gpu->object = NULL;
    gpu->fbo = gpu->target = 0;
    gpu->texture = NULL;
    gpu->width = gpu->height = 0;
    return ok;
}

// Called with the owning VirGL sub-context current. Its replacement may already be live.
void apv_destroy(struct apv_gpu *gpu) {
    Lane *lane = gpu->lane;
    if (lane->active == gpu) {
        invalidate(lane);
        lane->active = NULL;
    }
    release_target(gpu);
    if (gpu->interop) gpu->close(gpu->interop);
    if (gpu->context) ID3D11DeviceContext_Release(gpu->context);
    if (gpu->device) ID3D11Device_Release(gpu->device);
    free(gpu);
}

static int resize(struct apv_gpu *gpu, unsigned w, unsigned h) {
    Lane *lane = gpu->lane;
    invalidate(lane);
    if (!release_target(gpu)) return 0;
    D3D11_TEXTURE2D_DESC desc = {
        .Width = w, .Height = h, .MipLevels = 1, .ArraySize = 1,
        .Format = DXGI_FORMAT_R8G8B8A8_UNORM, .SampleDesc.Count = 1,
        .Usage = D3D11_USAGE_DEFAULT, .BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE,
    };
    CHECK(ID3D11Device_CreateTexture2D(gpu->device, &desc, NULL, &gpu->texture));
    glGenTextures(1, &gpu->target);
    gpu->object = gpu->attach(gpu->interop, gpu->texture, gpu->target, GL_TEXTURE_2D, WGL_ACCESS_READ_WRITE_NV);
    if (!gpu->object || !gpu->lock(gpu->interop, 1, &gpu->object)) return 0;
    GLint draw;
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
    glGenFramebuffers(1, &gpu->fbo);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, gpu->fbo);
    glFramebufferTexture2D(GL_DRAW_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, gpu->target, 0);
    int ok = glCheckFramebufferStatus(GL_DRAW_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, draw);
    if (!gpu->unlock(gpu->interop, 1, &gpu->object) || !ok) return 0;
    ++lane->instance;
    desc.MiscFlags = D3D11_RESOURCE_MISC_SHARED_NTHANDLE | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;
    for (unsigned i = 0; i < SLOTS; ++i) {
        Slot *slot = &lane->bridge.slots[i];
        CHECK(ID3D11Device_CreateTexture2D(gpu->device, &desc, NULL, &slot->texture));
        CHECK(ID3D11Texture2D_QueryInterface(slot->texture, &IID_IDXGIKeyedMutex, (void **)&slot->lock));
        IDXGIResource1 *resource;
        CHECK(ID3D11Texture2D_QueryInterface(slot->texture, &IID_IDXGIResource1, (void **)&resource));
        WCHAR name[96];
        slot_name(&lane->bridge, name, i, lane->instance);
        HRESULT hr = IDXGIResource1_CreateSharedHandle(resource, NULL, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, name, &slot->handle);
        IDXGIResource1_Release(resource);
        CHECK(hr);
    }
    gpu->width = w;
    gpu->height = h;
    fprintf(stderr, "APV D3D11 texture ring %ux%u\n", w, h);
    return 1;
}

static int publish(struct apv_gpu *gpu, GLuint source, unsigned width, unsigned height, LONG64 seq) {
    Lane *lane = gpu->lane;
    Ring *ring = lane->bridge.ring;
    if ((width != gpu->width || height != gpu->height) && !resize(gpu, width, height)) return 0;
    unsigned n = (unsigned)seq % SLOTS;
    Slot *slot = &lane->bridge.slots[n];
    HRESULT acquired = IDXGIKeyedMutex_AcquireSync(slot->lock, 0, 4);
    if (acquired == WAIT_TIMEOUT) return 1;
    if (acquired != S_OK) return 0;
    if (!gpu->lock(gpu->interop, 1, &gpu->object)) {
        IDXGIKeyedMutex_ReleaseSync(slot->lock, 0);
        return 0;
    }
    GLint read, draw;
    glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
    GLboolean scissor = glIsEnabled(GL_SCISSOR_TEST), srgb = glIsEnabled(GL_FRAMEBUFFER_SRGB);
    if (scissor) glDisable(GL_SCISSOR_TEST);
    if (srgb) glDisable(GL_FRAMEBUFFER_SRGB);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, source);
    // VirGL can leave GL_NONE on this FBO after a depth-only pass.
    GLint buffer;
    glGetIntegerv(GL_READ_BUFFER, &buffer);
    if (buffer != GL_COLOR_ATTACHMENT0) glReadBuffer(GL_COLOR_ATTACHMENT0);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, gpu->fbo);
    glBlitFramebuffer(0, 0, width, height, 0, 0, width, height, GL_COLOR_BUFFER_BIT, GL_NEAREST);
    if (buffer != GL_COLOR_ATTACHMENT0) glReadBuffer(buffer);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, draw);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, read);
    if (scissor) glEnable(GL_SCISSOR_TEST);
    if (srgb) glEnable(GL_FRAMEBUFFER_SRGB);
    int copied = glGetError() == GL_NO_ERROR;
    if (!gpu->unlock(gpu->interop, 1, &gpu->object)) {
        IDXGIKeyedMutex_ReleaseSync(slot->lock, 0);
        return 0;
    }
    if (!copied) return IDXGIKeyedMutex_ReleaseSync(slot->lock, 0) == S_OK;
    ID3D11DeviceContext_CopyResource(gpu->context, (ID3D11Resource *)slot->texture, (ID3D11Resource *)gpu->texture);
    InterlockedExchange(&ring->entries[n].instance, lane->instance);
    InterlockedExchange64(&ring->entries[n].generation, seq);
    return IDXGIKeyedMutex_ReleaseSync(slot->lock, 0) == S_OK;
}

static Lane *find_lane(const char *key) {
    static const char *names[] = {"APERTURE_BRIDGE_KEY", "APERTURE_BRIDGE_KEY_2", "APERTURE_BRIDGE_KEY_3"};
    static Lane lanes[ARRAYSIZE(names)];
    static int loaded;
    if (!loaded) {
        for (unsigned i = 0; i < ARRAYSIZE(lanes); ++i) {
            Lane *lane = &lanes[i];
            if (GetEnvironmentVariableA(names[i], (char *)lane->key, sizeof lane->key) != 64)
                lane->key[0] = 0;
        }
        loaded = 1;
    }
    for (unsigned i = 0; i < ARRAYSIZE(lanes); ++i) {
        if (!lanes[i].key[0]) continue;
        unsigned diff = 0;
        for (unsigned j = 0; j < 64; ++j) diff |= (unsigned char)key[j] ^ lanes[i].key[j];
        if (!diff) return &lanes[i];
    }
    return NULL;
}

void apv_marker(struct apv_gpu **owner, const char *msg, GLuint source, unsigned width, unsigned height) {
    if (!source || !width || !height || width > 4096 || height > 4096 || msg[69] != ':') return;
    Lane *lane = find_lane(msg + 5);
    if (!lane) return;
    uint64_t seq = 0;
    for (int i = 70; i < 86; ++i) {
        int c = msg[i];
        int digit = c >= '0' && c <= '9' ? c-'0' : c >= 'a' && c <= 'f' ? c-'a'+10 : -1;
        if (digit < 0) return;
        seq = seq * 16 + digit;
    }
    if (!seq || seq > INT64_MAX || (LONG64)seq <= lane->last) return;
    if (!lane->bridge.ring && !connect_ring(&lane->bridge, lane->key, 0)) return;
    if (epoch((LONG64)seq) != epoch(lane->last)) {
        invalidate(lane);
        lane->active = NULL;
        lane->failed = 0;
    }
    if (lane->failed) return;
    lane->last = (LONG64)seq;
    if (*owner && *owner != lane->active) {
        apv_destroy(*owner);
        *owner = NULL;
    }
    if (!*owner) {
        *owner = calloc(1, sizeof **owner);
        if (!*owner) return;
        (*owner)->lane = lane;
        if (!init_gpu(*owner)) goto failed;
    }
    lane->active = *owner;
    if (!publish(*owner, source, width, height, lane->last)) goto failed;
    InterlockedExchange64(&lane->bridge.ring->latest, lane->last);
    return;

failed:
    fprintf(stderr, "APV bridge failed (win32=%lu)\n", GetLastError());
    lane->failed = 1;
    apv_destroy(*owner);
    *owner = NULL;
}
