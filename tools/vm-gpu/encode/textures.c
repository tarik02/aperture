#include "textures.h"
#include <d3d10.h>

static Bridge bridge;

bool textures_start(const char key[KEY], bool create) { return open_bridge(&bridge, key, create); }

bool textures_bridge_ready(void) {
    return bridge.shared && load32(&bridge.shared->state) == BRIDGE_READY;
}

static Ring *find(uint64_t source) {
    for (unsigned n = 0; n < RINGS; ++n)
        if (load64(&bridge.shared->rings[n].source) == (LONG64)source)
            return &bridge.shared->rings[n];
    return NULL;
}

static Slot *find_slot(Ring *ring, Texture texture) {
    for (unsigned i = 0; i < SLOTS; ++i)
        if (load64(&ring->slots[i].generation) == (LONG64)texture.generation &&
            load64(&ring->source) == (LONG64)texture.source)
            return &ring->slots[i];
    return NULL;
}

Presence textures_wait(Texture texture) {
    ULONGLONG deadline = GetTickCount64() + TEXTURE_WAIT_MS;
    for (;;) {
        if (load32(&bridge.shared->state) == BRIDGE_UNAVAILABLE)
            return TEXTURE_UNAVAILABLE;
        Ring *ring = find(texture.source);
        if (ring && load64(&ring->latest) >= (LONG64)texture.generation)
            return find_slot(ring, texture) ? TEXTURE_THERE : TEXTURE_MISSED;
        if (GetTickCount64() > deadline)
            return TEXTURE_MISSED;
        Sleep(1);
    }
}

static bool make_device(Gpu *gpu, IDXGIAdapter1 *adapter) {
    if (FAILED(D3D11CreateDevice((IDXGIAdapter *)adapter, D3D_DRIVER_TYPE_UNKNOWN, NULL,
                                 D3D11_CREATE_DEVICE_VIDEO_SUPPORT, NULL, 0, D3D11_SDK_VERSION, &gpu->device,
                                 NULL, &gpu->context)))
        return false;
    // Media Foundation's encoders use it on threads of their own.
    ID3D10Multithread *threads;
    if (SUCCEEDED(ID3D11Device_QueryInterface(gpu->device, &IID_ID3D10Multithread, (void **)&threads))) {
        ID3D10Multithread_SetMultithreadProtected(threads, TRUE);
        ID3D10Multithread_Release(threads);
    }
    return true;
}

bool gpu_open(Gpu *gpu) {
    gpu->adapter = bridge.shared->adapter;
    IDXGIFactory1 *factory;
    if (FAILED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory)))
        return false;
    IDXGIAdapter1 *adapter;
    for (UINT i = 0; !gpu->device && IDXGIFactory1_EnumAdapters1(factory, i, &adapter) == S_OK; ++i) {
        DXGI_ADAPTER_DESC1 description;
        if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &description)) &&
            !memcmp(&description.AdapterLuid, &gpu->adapter, sizeof gpu->adapter))
            make_device(gpu, adapter);
        IDXGIAdapter1_Release(adapter);
    }
    IDXGIFactory1_Release(factory);
    return gpu->device != NULL;
}

ID3D11Texture2D *gpu_make_texture(const Gpu *gpu, const Settings *settings) {
    D3D11_TEXTURE2D_DESC description = {
        .Width = settings->width,
        .Height = settings->height,
        .MipLevels = 1,
        .ArraySize = 1,
        .Format = DXGI_FORMAT_R8G8B8A8_UNORM,
        .SampleDesc.Count = 1,
        .BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE,
    };
    ID3D11Texture2D *texture = NULL;
    ID3D11Device_CreateTexture2D(gpu->device, &description, NULL, &texture);
    return texture;
}

static void forget(Opened *opened) {
    if (opened->lock)
        IDXGIKeyedMutex_Release(opened->lock);
    if (opened->texture)
        ID3D11Texture2D_Release(opened->texture);
    *opened = (Opened){0};
}

void gpu_close(Gpu *gpu) {
    for (unsigned i = 0; i < SLOTS; ++i)
        forget(&gpu->opened[i]);
    if (gpu->context)
        ID3D11DeviceContext_Release(gpu->context);
    if (gpu->device)
        ID3D11Device_Release(gpu->device);
    *gpu = (Gpu){0};
}

static bool open_texture(Gpu *gpu, Opened *opened, LONG id) {
    if (opened->id == id)
        return true;
    forget(opened);
    ID3D11Device1 *device;
    if (FAILED(ID3D11Device_QueryInterface(gpu->device, &IID_ID3D11Device1, (void **)&device)))
        return false;
    WCHAR name[96];
    texture_name(&bridge, id, name);
    HRESULT status = ID3D11Device1_OpenSharedResourceByName(
        device, name, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, &IID_ID3D11Texture2D,
        (void **)&opened->texture);
    ID3D11Device1_Release(device);
    if (FAILED(status) || FAILED(ID3D11Texture2D_QueryInterface(opened->texture, &IID_IDXGIKeyedMutex,
                                                                (void **)&opened->lock))) {
        forget(opened);
        return false;
    }
    opened->id = id;
    return true;
}

static bool has_size(ID3D11Texture2D *texture, const Settings *settings) {
    D3D11_TEXTURE2D_DESC description;
    ID3D11Texture2D_GetDesc(texture, &description);
    return (description.Width & ~1u) == settings->width && (description.Height & ~1u) == settings->height;
}

Presence textures_copy(Gpu *gpu, Texture texture, const Settings *settings, ID3D11Texture2D *into) {
    Ring *ring = find(texture.source);
    Slot *slot = ring ? find_slot(ring, texture) : NULL;
    if (!slot)
        return TEXTURE_MISSED;
    Opened *opened = &gpu->opened[slot - ring->slots];
    if (!open_texture(gpu, opened, load32(&slot->texture)) || !has_size(opened->texture, settings))
        return TEXTURE_MISSED;
    if (IDXGIKeyedMutex_AcquireSync(opened->lock, MUTEX_KEY, 20) != S_OK)
        return TEXTURE_MISSED;
    // Nobody writes it while it is locked, but somebody may have before.
    bool same = find_slot(ring, texture) == slot && load32(&slot->texture) == opened->id;
    if (same) {
        D3D11_BOX part = {0, 0, 0, settings->width, settings->height, 1};
        ID3D11DeviceContext_CopySubresourceRegion(gpu->context, (ID3D11Resource *)into, 0, 0, 0, 0,
                                                  (ID3D11Resource *)opened->texture, 0, &part);
    }
    if (IDXGIKeyedMutex_ReleaseSync(opened->lock, MUTEX_KEY) != S_OK)
        return TEXTURE_UNAVAILABLE;
    return same ? TEXTURE_THERE : TEXTURE_MISSED;
}
