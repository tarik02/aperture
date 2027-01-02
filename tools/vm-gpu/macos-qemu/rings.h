#pragma once
#include "protocol.h"
#include <CoreVideo/CoreVideo.h>

// The textures of each source, as IOSurfaces. Made on the render thread, read on those of
// the connections.

// A surface to draw the source's next texture into; NULL when it has none to spare.
CVPixelBufferRef rings_reserve(uint64_t source, int width, int height);

// Has the surface be the texture. Without one the texture is lost, and nobody waits for it.
void rings_publish(Texture texture, CVPixelBufferRef surface);

// Waits a moment for a texture that is not there yet. NULL when it is gone. The caller
// releases it.
CVPixelBufferRef rings_take(Texture texture, uint32_t width, uint32_t height);

// Called for a source once a connection reads it no more.
void rings_leave(uint64_t source);
