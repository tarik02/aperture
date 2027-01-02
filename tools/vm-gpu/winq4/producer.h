#pragma once
#include <epoxy/gl.h>
#include <stddef.h>

// Takes a marker of the guest's, with `framebuffer` being what it has just drawn. `owner` is
// the sub-context, which is current.
void apv_marker(const void *owner, const char *message, size_t length, GLuint framebuffer, unsigned width,
                unsigned height);

// For a sub-context that is about to end, and still current.
void apv_forget(const void *owner);
