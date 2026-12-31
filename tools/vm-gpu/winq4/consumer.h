#include "bridge.h"

static Bridge bridge;

int start_bridge(void) {
    unsigned char key[65];
    if (GetEnvironmentVariableA("APERTURE_BRIDGE_KEY", (char *)key, sizeof key) != 64) return 0;
    int ok = connect_ring(&bridge, key, 1);
    SecureZeroMemory(key, sizeof key);
    return ok;
}

static int open_texture(Slot *slot, unsigned n, LONG instance) {
    WCHAR name[96];
    slot_name(&bridge, name, n, instance);
    ID3D11Device1 *dev;
    if (FAILED(ID3D11Device_QueryInterface(enc.device, &IID_ID3D11Device1, (void **)&dev))) return 0;
    HRESULT hr = ID3D11Device1_OpenSharedResourceByName(dev, name,
        DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, &IID_ID3D11Texture2D, (void **)&slot->texture);
    ID3D11Device1_Release(dev);
    if (FAILED(hr)) {
        fprintf(stderr, "APV open texture failed (%lx)\n", (unsigned long)hr);
        return 0;
    }
    if (FAILED(ID3D11Texture2D_QueryInterface(slot->texture, &IID_IDXGIKeyedMutex, (void **)&slot->lock))) return 0;
    D3D11_TEXTURE2D_DESC desc;
    ID3D11Texture2D_GetDesc(slot->texture, &desc);
    if ((desc.Width & ~1u) != enc.width || (desc.Height & ~1u) != enc.height ||
        desc.Format != DXGI_FORMAT_R8G8B8A8_UNORM) return 0;
    slot->instance = instance;
    return 1;
}

static int copy_generation(const unsigned char wire[8]) {
    uint64_t raw = 0;
    for (unsigned i = 0; i < 8; ++i) raw = (raw << 8) | wire[i];
    if (!raw || raw > INT64_MAX) return -1;
    LONG64 seq = (LONG64)raw;
    unsigned n = (unsigned)seq % SLOTS;
    Slot *slot = &bridge.slots[n];
    Ring *ring = bridge.ring;
    Published *ready = &ring->entries[n];
    ULONGLONG start = GetTickCount64();
    LONG64 latest;
    while ((latest = InterlockedCompareExchange64(&ring->latest, 0, 0)) < seq) {
        if (GetTickCount64() - start > 1000) {
            fprintf(stderr, "APV texture wait timeout\n");
            return -1;
        }
        if (GetTickCount64() == start) SwitchToThread(); else Sleep(1);
    }
    if (epoch(latest) != epoch(seq)) return 0;
    LONG64 generation = InterlockedCompareExchange64(&ready->generation, 0, 0);
    if (generation != seq) return 0;
    LONG current = InterlockedCompareExchange(&ready->instance, 0, 0);
    if (slot->instance != current || !slot->lock) {
        clear_slot(slot);
        if (!open_texture(slot, n, current)) return InterlockedCompareExchange64(&ready->generation, 0, 0) != seq ? 0 : -1;
    }
    if (IDXGIKeyedMutex_AcquireSync(slot->lock, 0, 20) != S_OK) return 0;
    int match = InterlockedCompareExchange64(&ready->generation, 0, 0) == seq &&
                InterlockedCompareExchange(&ready->instance, 0, 0) == current;
    if (match) {
        D3D11_BOX src = {0, 0, 0, enc.width, enc.height, 1};
        ID3D11DeviceContext_CopySubresourceRegion(enc.context, (ID3D11Resource *)enc.texture,
            0, 0, 0, 0, (ID3D11Resource *)slot->texture, 0, &src);
    }
    if (IDXGIKeyedMutex_ReleaseSync(slot->lock, 0) != S_OK) return -1;
    return match;
}
