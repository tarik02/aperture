#pragma once
#include <epoxy/gl.h>
#include <stddef.h>

void apv_marker(const void *owner, const char *message, size_t length, GLuint framebuffer, unsigned width,
                unsigned height);
void apv_forget(const void *owner);
