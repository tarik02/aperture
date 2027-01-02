// Copies the framebuffers that the guest marks into textures the encoder can read. Runs on
// VirGL's render thread, with the context that drew current.
#include "producer.h"
#include "bridge.h"
#include "virglrenderer.h"
#include <GL/wglext.h>

// A source that published nothing for this long gives way to a new one.
enum { FORGOTTEN_AFTER_MS = 30000 };

typedef struct {
    ID3D11Texture2D *texture;
    IDXGIKeyedMutex *lock;
    HANDLE name;
    LONG id;
} Copy;

typedef struct {
    // The VirGL sub-context that publishes the source.
    const void *owner;
    ULONGLONG used;
    unsigned width, height;
    // What GL draws into. Textures with a keyed mutex cannot be shared with it.
    ID3D11Texture2D *texture;
    HANDLE object;
    GLuint name;
    Copy copies[SLOTS];
} Target;

static struct {
    Bridge bridge;
    char key[KEY + 1];
    ID3D11Device *device;
    ID3D11DeviceContext *context;
    HANDLE interop;
    PFNWGLDXOPENDEVICENVPROC open;
    PFNWGLDXCLOSEDEVICENVPROC close;
    PFNWGLDXREGISTEROBJECTNVPROC attach;
    PFNWGLDXUNREGISTEROBJECTNVPROC detach;
    PFNWGLDXLOCKOBJECTSNVPROC lock;
    PFNWGLDXUNLOCKOBJECTSNVPROC unlock;
    // One for each ring in the shared memory.
    Target targets[RINGS];
    LONG textures;
} gpu;

static bool failed(const char *what, unsigned long code) {
    fprintf(stderr, "APV2 %s failed: %lx\n", what, code);
    return false;
}

#define TRY(call)                              \
    do {                                       \
        HRESULT status_ = (call);              \
        if (FAILED(status_))                   \
            return failed(#call, status_);     \
    } while (0)

static bool load_interop(void) {
#define LOAD(field, name) ((gpu.field = (__typeof__(gpu.field))wglGetProcAddress(name)) != NULL)
    return LOAD(open, "wglDXOpenDeviceNV") && LOAD(close, "wglDXCloseDeviceNV") &&
           LOAD(attach, "wglDXRegisterObjectNV") && LOAD(detach, "wglDXUnregisterObjectNV") &&
           LOAD(lock, "wglDXLockObjectsNV") && LOAD(unlock, "wglDXUnlockObjectsNV");
#undef LOAD
}

// What GL kept from VirGL's own commands. Bounded, as a lost context may answer without end.
static void forget_errors(void) {
    for (int i = 0; i < 16 && glGetError() != GL_NO_ERROR; ++i) {
    }
}

// The adapter that GL draws on, which need not be the first nor the one with the display.
static bool gl_adapter(LUID *adapter) {
    PFNGLGETUNSIGNEDBYTEVEXTPROC get =
        (PFNGLGETUNSIGNEDBYTEVEXTPROC)wglGetProcAddress("glGetUnsignedBytevEXT");
    if (!get || !epoxy_has_gl_extension("GL_EXT_memory_object_win32"))
        return false;
    forget_errors();
    get(GL_DEVICE_LUID_EXT, (GLubyte *)adapter);
    return glGetError() == GL_NO_ERROR;
}

static bool make_device(LUID wanted) {
    IDXGIFactory1 *factory;
    TRY(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory));
    IDXGIAdapter1 *adapter;
    for (UINT i = 0; !gpu.device && IDXGIFactory1_EnumAdapters1(factory, i, &adapter) == S_OK; ++i) {
        DXGI_ADAPTER_DESC1 description;
        if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &description)) &&
            !memcmp(&description.AdapterLuid, &wanted, sizeof wanted) &&
            SUCCEEDED(D3D11CreateDevice((IDXGIAdapter *)adapter, D3D_DRIVER_TYPE_UNKNOWN, NULL, 0, NULL, 0,
                                        D3D11_SDK_VERSION, &gpu.device, NULL, &gpu.context)))
            fprintf(stderr, "APV2 textures on %ls\n", description.Description);
        IDXGIAdapter1_Release(adapter);
    }
    IDXGIFactory1_Release(factory);
    return gpu.device != NULL;
}

static bool start_gpu(void) {
    LUID adapter;
    if (!load_interop())
        return failed("looking for WGL_NV_DX_interop2", GetLastError());
    if (!gl_adapter(&adapter))
        return failed("looking for the adapter of GL", glGetError());
    if (!make_device(adapter))
        return failed("making a device on the adapter of GL", 0);
    gpu.interop = gpu.open(gpu.device);
    if (!gpu.interop)
        return failed("wglDXOpenDeviceNV", GetLastError());
    gpu.bridge.shared->adapter = adapter;
    return true;
}

// Without the encoder's memory, or when this was tried before and failed, nothing is done.
static bool ready(void) {
    static bool started;
    if (!started) {
        started = true;
        DWORD length = GetEnvironmentVariableA("APERTURE_TEXTURE_KEY", gpu.key, sizeof gpu.key);
        if (length != KEY || !valid_key(gpu.key) || !open_bridge(&gpu.bridge, gpu.key, false))
            return false;
        LONG state = start_gpu() ? BRIDGE_READY : BRIDGE_UNAVAILABLE;
        InterlockedExchange(&gpu.bridge.shared->state, state);
    }
    return gpu.bridge.shared && gpu.bridge.shared->state == BRIDGE_READY;
}

static void release(unsigned n) {
    Target *target = &gpu.targets[n];
    Ring *ring = &gpu.bridge.shared->rings[n];
    for (unsigned i = 0; i < SLOTS; ++i) {
        InterlockedExchange64(&ring->slots[i].generation, 0);
        Copy *copy = &target->copies[i];
        if (copy->name)
            CloseHandle(copy->name);
        if (copy->lock)
            IDXGIKeyedMutex_Release(copy->lock);
        if (copy->texture)
            ID3D11Texture2D_Release(copy->texture);
        *copy = (Copy){0};
    }
    if (target->object)
        gpu.detach(gpu.interop, target->object);
    if (target->name)
        glDeleteTextures(1, &target->name);
    if (target->texture)
        ID3D11Texture2D_Release(target->texture);
    target->object = NULL;
    target->name = 0;
    target->texture = NULL;
    target->width = target->height = 0;
}

static void forget(unsigned n) {
    release(n);
    InterlockedExchange64(&gpu.bridge.shared->rings[n].source, 0);
    InterlockedExchange64(&gpu.bridge.shared->rings[n].latest, 0);
    gpu.targets[n] = (Target){0};
}

static unsigned find(LONG64 source) {
    for (unsigned n = 0; n < RINGS; ++n)
        if (gpu.bridge.shared->rings[n].source == source)
            return n;
    return RINGS;
}

static unsigned make(const void *owner, LONG64 source) {
    ULONGLONG now = GetTickCount64();
    unsigned oldest = 0;
    for (unsigned n = 0; n < RINGS; ++n) {
        if (gpu.targets[n].owner && now - gpu.targets[n].used > FORGOTTEN_AFTER_MS)
            forget(n);
        if (gpu.targets[n].used < gpu.targets[oldest].used)
            oldest = n;
    }
    forget(oldest);
    gpu.targets[oldest].owner = owner;
    InterlockedExchange64(&gpu.bridge.shared->rings[oldest].source, source);
    return oldest;
}

static bool make_copy(const D3D11_TEXTURE2D_DESC *description, Copy *copy) {
    TRY(ID3D11Device_CreateTexture2D(gpu.device, description, NULL, &copy->texture));
    TRY(ID3D11Texture2D_QueryInterface(copy->texture, &IID_IDXGIKeyedMutex, (void **)&copy->lock));
    IDXGIResource1 *resource;
    TRY(ID3D11Texture2D_QueryInterface(copy->texture, &IID_IDXGIResource1, (void **)&resource));
    copy->id = ++gpu.textures;
    WCHAR name[96];
    texture_name(&gpu.bridge, copy->id, name);
    HRESULT status = IDXGIResource1_CreateSharedHandle(
        resource, NULL, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, name, &copy->name);
    IDXGIResource1_Release(resource);
    TRY(status);
    return true;
}

static bool resize(unsigned n, unsigned width, unsigned height) {
    release(n);
    Target *target = &gpu.targets[n];
    D3D11_TEXTURE2D_DESC description = {
        .Width = width,
        .Height = height,
        .MipLevels = 1,
        .ArraySize = 1,
        .Format = DXGI_FORMAT_R8G8B8A8_UNORM,
        .SampleDesc.Count = 1,
        .BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE,
    };
    TRY(ID3D11Device_CreateTexture2D(gpu.device, &description, NULL, &target->texture));
    glGenTextures(1, &target->name);
    target->object =
        gpu.attach(gpu.interop, target->texture, target->name, GL_TEXTURE_2D, WGL_ACCESS_WRITE_DISCARD_NV);
    if (!target->object)
        return failed("wglDXRegisterObjectNV", GetLastError());
    description.MiscFlags = D3D11_RESOURCE_MISC_SHARED_NTHANDLE | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;
    for (unsigned i = 0; i < SLOTS; ++i)
        if (!make_copy(&description, &target->copies[i]))
            return false;
    target->width = width;
    target->height = height;
    fprintf(stderr, "APV2 ring %u: %ux%u\n", n, width, height);
    return true;
}

static bool blit(GLuint from, GLuint to, unsigned width, unsigned height) {
    forget_errors();
    GLint read, draw, buffer;
    glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
    GLboolean scissor = glIsEnabled(GL_SCISSOR_TEST), srgb = glIsEnabled(GL_FRAMEBUFFER_SRGB);
    glDisable(GL_SCISSOR_TEST);
    glDisable(GL_FRAMEBUFFER_SRGB);
    GLuint framebuffer;
    glGenFramebuffers(1, &framebuffer);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, framebuffer);
    glFramebufferTexture2D(GL_DRAW_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, to, 0);
    bool complete = glCheckFramebufferStatus(GL_DRAW_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
    if (complete) {
        glBindFramebuffer(GL_READ_FRAMEBUFFER, from);
        // VirGL can leave GL_NONE here after a pass that only draws depth.
        glGetIntegerv(GL_READ_BUFFER, &buffer);
        glReadBuffer(GL_COLOR_ATTACHMENT0);
        glBlitFramebuffer(0, 0, width, height, 0, 0, width, height, GL_COLOR_BUFFER_BIT, GL_NEAREST);
        glReadBuffer(buffer);
    }
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, draw);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, read);
    glDeleteFramebuffers(1, &framebuffer);
    if (scissor)
        glEnable(GL_SCISSOR_TEST);
    if (srgb)
        glEnable(GL_FRAMEBUFFER_SRGB);
    return glGetError() == GL_NO_ERROR && complete;
}

static bool fill(Target *target, Copy *copy, GLuint framebuffer) {
    if (!gpu.lock(gpu.interop, 1, &target->object))
        return failed("wglDXLockObjectsNV", GetLastError());
    bool drawn = blit(framebuffer, target->name, target->width, target->height);
    if (!gpu.unlock(gpu.interop, 1, &target->object))
        return failed("wglDXUnlockObjectsNV", GetLastError());
    if (drawn)
        ID3D11DeviceContext_CopyResource(gpu.context, (ID3D11Resource *)copy->texture,
                                         (ID3D11Resource *)target->texture);
    return drawn;
}

static bool publish(unsigned n, GLuint framebuffer, unsigned width, unsigned height, LONG64 generation) {
    Target *target = &gpu.targets[n];
    Ring *ring = &gpu.bridge.shared->rings[n];
    if ((target->width != width || target->height != height) && !resize(n, width, height)) {
        release(n);
        return false;
    }
    unsigned oldest = 0;
    for (unsigned i = 1; i < SLOTS; ++i)
        if (ring->slots[i].generation < ring->slots[oldest].generation)
            oldest = i;
    Slot *slot = &ring->slots[oldest];
    Copy *copy = &target->copies[oldest];
    // An encoder that still reads it does so for a moment only.
    if (IDXGIKeyedMutex_AcquireSync(copy->lock, MUTEX_KEY, 4) != S_OK)
        return false;
    InterlockedExchange64(&slot->generation, 0);
    bool filled = fill(target, copy, framebuffer);
    if (filled) {
        InterlockedExchange(&slot->texture, copy->id);
        InterlockedExchange64(&slot->generation, generation);
    }
    IDXGIKeyedMutex_ReleaseSync(copy->lock, MUTEX_KEY);
    return filled;
}

void apv_marker(const void *owner, const char *message, size_t length, GLuint framebuffer, unsigned width,
                unsigned height) {
    Texture texture;
    if (!framebuffer || !width || !height || width > LONGEST_SIDE || height > LONGEST_SIDE || !ready() ||
        !read_marker(message, length, gpu.key, &texture))
        return;
    unsigned n = find((LONG64)texture.source);
    if (n == RINGS)
        n = make(owner, (LONG64)texture.source);
    gpu.targets[n].used = GetTickCount64();
    Ring *ring = &gpu.bridge.shared->rings[n];
    if ((LONG64)texture.generation <= ring->latest)
        return;
    publish(n, framebuffer, width, height, (LONG64)texture.generation);
    // Also when it was lost, for nobody to wait for it.
    InterlockedExchange64(&ring->latest, (LONG64)texture.generation);
}

void apv_forget(const void *owner) {
    if (!gpu.bridge.shared)
        return;
    if (!owner) {
        for (unsigned n = 0; n < RINGS; ++n)
            forget(n);
        if (gpu.interop) {
            gpu.close(gpu.interop);
            gpu.interop = NULL;
        }
        if (gpu.context) {
            ID3D11DeviceContext_Release(gpu.context);
            gpu.context = NULL;
        }
        if (gpu.device) {
            ID3D11Device_Release(gpu.device);
            gpu.device = NULL;
        }
        return;
    }
    for (unsigned n = 0; n < RINGS; ++n)
        if (gpu.targets[n].owner == owner)
            forget(n);
}

__attribute__((constructor)) static void register_apv_bridge(void) {
    virgl_renderer_set_apv_callbacks(apv_marker, apv_forget);
}
