#define WIN32_LEAN_AND_MEAN
#include "bridge.h"
#include <epoxy/gl.h>
#include <GL/wglext.h>

void apv_marker(const char *msg, GLuint source, unsigned width, unsigned height);

static struct {
    ID3D11Device *device;
    ID3D11DeviceContext *context;
    ID3D11Texture2D *texture;
    HANDLE interop, object;
    HGLRC gl;
    GLuint target, fbo;
    unsigned width, height;
    LONG instance;
    PFNWGLDXOPENDEVICENVPROC open;
    PFNWGLDXREGISTEROBJECTNVPROC attach;
    PFNWGLDXUNREGISTEROBJECTNVPROC detach;
    PFNWGLDXLOCKOBJECTSNVPROC lock;
    PFNWGLDXUNLOCKOBJECTSNVPROC unlock;
} gpu;

#define CHECK(op) do { HRESULT hr_ = (op); if (FAILED(hr_)) { fprintf(stderr, "APV %s failed: %lx\n", #op, (unsigned long)hr_); return 0; } } while (0)

static int init_gpu(const unsigned char *key) {
    if (!connect_ring(key, 0)) return 0;
    gpu.gl = wglGetCurrentContext();
    if (!gpu.gl) return 0;
    gpu.open = (PFNWGLDXOPENDEVICENVPROC)wglGetProcAddress("wglDXOpenDeviceNV");
    gpu.attach = (PFNWGLDXREGISTEROBJECTNVPROC)wglGetProcAddress("wglDXRegisterObjectNV");
    gpu.detach = (PFNWGLDXUNREGISTEROBJECTNVPROC)wglGetProcAddress("wglDXUnregisterObjectNV");
    gpu.lock = (PFNWGLDXLOCKOBJECTSNVPROC)wglGetProcAddress("wglDXLockObjectsNV");
    gpu.unlock = (PFNWGLDXUNLOCKOBJECTSNVPROC)wglGetProcAddress("wglDXUnlockObjectsNV");
    if (!gpu.open || !gpu.attach || !gpu.detach || !gpu.lock || !gpu.unlock) return 0;
    IDXGIFactory1 *factory;
    CHECK(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory));
    IDXGIAdapter1 *adapter;
    for (UINT i = 0; SUCCEEDED(IDXGIFactory1_EnumAdapters1(factory, i, &adapter)); ++i) {
        DXGI_ADAPTER_DESC1 desc;
        if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &desc)) && desc.VendorId == 0x10de && !(desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) {
            D3D11CreateDevice((IDXGIAdapter *)adapter, D3D_DRIVER_TYPE_UNKNOWN, NULL, 0, NULL, 0,
                               D3D11_SDK_VERSION, &gpu.device, NULL, &gpu.context);
        }
        IDXGIAdapter1_Release(adapter);
        if (gpu.device) break;
    }
    IDXGIFactory1_Release(factory);
    if (!gpu.device) return 0;
    gpu.interop = gpu.open(gpu.device);
    return gpu.interop != NULL;
}

static int resize(unsigned w, unsigned h) {
    if (gpu.object && !gpu.detach(gpu.interop, gpu.object)) return 0;
    if (gpu.target) glDeleteTextures(1, &gpu.target);
    if (gpu.texture) ID3D11Texture2D_Release(gpu.texture);
    if (gpu.fbo) glDeleteFramebuffers(1, &gpu.fbo);
    for (int i = 0; i < SLOTS; ++i) {
        InterlockedExchange64(&ring->entries[i].generation, 0);
        clear_slot(&slots[i]);
    }
    D3D11_TEXTURE2D_DESC desc = {
        .Width = w, .Height = h, .MipLevels = 1, .ArraySize = 1,
        .Format = DXGI_FORMAT_R8G8B8A8_UNORM, .SampleDesc.Count = 1,
        .Usage = D3D11_USAGE_DEFAULT, .BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE,
    };
    CHECK(ID3D11Device_CreateTexture2D(gpu.device, &desc, NULL, &gpu.texture));
    glGenTextures(1, &gpu.target);
    gpu.object = gpu.attach(gpu.interop, gpu.texture, gpu.target, GL_TEXTURE_2D, WGL_ACCESS_READ_WRITE_NV);
    if (!gpu.object || !gpu.lock(gpu.interop, 1, &gpu.object)) return 0;
    GLint draw;
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
    glGenFramebuffers(1, &gpu.fbo);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, gpu.fbo);
    glFramebufferTexture2D(GL_DRAW_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, gpu.target, 0);
    int ok = glCheckFramebufferStatus(GL_DRAW_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, draw);
    if (!gpu.unlock(gpu.interop, 1, &gpu.object) || !ok) return 0;
    ++gpu.instance;
    desc.MiscFlags = D3D11_RESOURCE_MISC_SHARED_NTHANDLE | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;
    for (unsigned i = 0; i < SLOTS; ++i) {
        Slot *slot = &slots[i];
        CHECK(ID3D11Device_CreateTexture2D(gpu.device, &desc, NULL, &slot->texture));
        CHECK(ID3D11Texture2D_QueryInterface(slot->texture, &IID_IDXGIKeyedMutex, (void **)&slot->lock));
        IDXGIResource1 *resource;
        CHECK(ID3D11Texture2D_QueryInterface(slot->texture, &IID_IDXGIResource1, (void **)&resource));
        WCHAR name[96];
        slot_name(name, i, gpu.instance);
        HRESULT hr = IDXGIResource1_CreateSharedHandle(resource, NULL, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, name, &slot->handle);
        IDXGIResource1_Release(resource);
        CHECK(hr);
    }
    gpu.width = w;
    gpu.height = h;
    fprintf(stderr, "APV D3D11 texture ring %ux%u\n", w, h);
    return 1;
}

static int publish(GLuint source, unsigned width, unsigned height, LONG64 seq) {
    if (wglGetCurrentContext() != gpu.gl) return 0;
    if ((width != gpu.width || height != gpu.height) && !resize(width, height)) return 0;
    unsigned n = (unsigned)seq % SLOTS;
    Slot *slot = &slots[n];
    HRESULT acquired = IDXGIKeyedMutex_AcquireSync(slot->lock, 0, 4);
    if (acquired == WAIT_TIMEOUT) return 1;
    if (acquired != S_OK) return 0;
    if (!gpu.lock(gpu.interop, 1, &gpu.object)) return 0;
    GLint read, draw;
    glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
    GLboolean scissor = glIsEnabled(GL_SCISSOR_TEST), srgb = glIsEnabled(GL_FRAMEBUFFER_SRGB);
    if (scissor) glDisable(GL_SCISSOR_TEST);
    if (srgb) glDisable(GL_FRAMEBUFFER_SRGB);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, source);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, gpu.fbo);
    glBlitFramebuffer(0, 0, width, height, 0, 0, width, height, GL_COLOR_BUFFER_BIT, GL_NEAREST);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, draw);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, read);
    if (scissor) glEnable(GL_SCISSOR_TEST);
    if (srgb) glEnable(GL_FRAMEBUFFER_SRGB);
    if (!gpu.unlock(gpu.interop, 1, &gpu.object)) return 0;
    ID3D11DeviceContext_CopyResource(gpu.context, (ID3D11Resource *)slot->texture, (ID3D11Resource *)gpu.texture);
    InterlockedExchange(&ring->entries[n].instance, gpu.instance);
    InterlockedExchange64(&ring->entries[n].generation, seq);
    return IDXGIKeyedMutex_ReleaseSync(slot->lock, 0) == S_OK;
}

void apv_marker(const char *msg, GLuint source, unsigned width, unsigned height) {
    static int state;
    static unsigned char key[65];
    if (state < 0 || !source || !width || !height || width > 4096 || height > 4096 || msg[69] != ':') return;
    if (!state && GetEnvironmentVariableA("APERTURE_BRIDGE_KEY", (char *)key, sizeof key) != 64) { state = -1; return; }
    unsigned diff = 0;
    for (unsigned i = 0; i < 64; ++i) diff |= (unsigned char)msg[i+5] ^ key[i];
    if (diff) return;
    uint64_t seq = 0;
    for (int i = 70; i < 86; ++i) {
        int c = msg[i];
        int digit = c >= '0' && c <= '9' ? c-'0' : c >= 'a' && c <= 'f' ? c-'a'+10 : -1;
        if (digit < 0) return;
        seq = seq * 16 + digit;
    }
    if (!seq || seq > INT64_MAX) return;
    if ((!state && !init_gpu(key)) || !publish(source, width, height, (LONG64)seq)) {
        fprintf(stderr, "APV bridge stopped (win32=%lu)\n", GetLastError());
        state = -1;
    } else {
        InterlockedExchange64(&ring->latest, (LONG64)seq);
        state = 1;
    }
}
