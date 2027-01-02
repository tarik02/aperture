#pragma once
#include "bridge.h"

// The guest's textures, as one connection reads them.
typedef struct {
    LONG id;
    ID3D11Texture2D *texture;
    IDXGIKeyedMutex *lock;
} Opened;

typedef struct {
    ID3D11Device *device;
    ID3D11DeviceContext *context;
    LUID adapter;
    Opened opened[SLOTS];
} Gpu;

typedef enum { TEXTURE_THERE, TEXTURE_MISSED, TEXTURE_UNAVAILABLE } Presence;

// Once, before QEMU starts (create = true), or on restart to attach to existing shared memory.
bool textures_start(const char key[KEY], bool create);
bool textures_bridge_ready(void);

// Waits a moment for a texture that is not there yet.
Presence textures_wait(Texture texture);

// A device on the adapter that the guest's graphics run on, where its textures are.
bool gpu_open(Gpu *gpu);
void gpu_close(Gpu *gpu);

// RGBA, of the size that is encoded.
ID3D11Texture2D *gpu_make_texture(const Gpu *gpu, const Settings *settings);

// Copies the texture as far as `into` reaches, when it is still there.
Presence textures_copy(Gpu *gpu, Texture texture, const Settings *settings, ID3D11Texture2D *into);
