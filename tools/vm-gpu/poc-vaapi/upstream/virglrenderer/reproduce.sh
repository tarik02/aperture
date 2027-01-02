#!/bin/bash
# reproduce.sh SOURCE BUILD: links sampler-swizzle.c with the shader translator of a virglrenderer that was built in
# BUILD. Prints the GLSL, and FAIL or PASS. Needs no GPU and no guest.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "$1" && pwd) build=$(cd "$2" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
aux=$src/src/gallium/auxiliary util=$src/src/mesa/util
# The two functions of vrend_renderer.c that the translator calls, which would bring in all of GL.
cat >"$out/stubs.c" <<'C'
#include <stdbool.h>
const char *vrend_print_context_name(const void *ctx) { (void)ctx; return "test"; }
bool vrend_context_has_debug_flag(const void *ctx, int flag) { (void)ctx; (void)flag; return false; }
C
${CC:-cc} -w -std=gnu11 -D_GNU_SOURCE -include "$build/config.h" -ffunction-sections -fdata-sections -Wl,--gc-sections \
    $(for d in $(dirname $(find "$build" -name u_format_gen.h -o -name virgl-version.h)) "$src"/src{,/vrend,/gallium/include,/mesa,/mesa/compat,/mesa/pipe,/mesa/util} "$aux" "$aux/util"; do echo "-I$d"; done) \
    ${EPOXY_CFLAGS:-$(pkg-config --cflags epoxy)} \
    "$here/sampler-swizzle.c" "$out/stubs.c" "$src"/src/vrend/vrend_{shader,debug,tweaks}.c "$src/src/virgl_util.c" \
    "$aux"/tgsi/*.c "$aux"/cso_cache/*.c "$aux/util/u_format.c" $(find "$build" -name u_format_table.c) \
    "$util"/{u_math,u_debug,ralloc,bitscan,os_misc,u_cpu_detect,hash_table,u_hash_table,os_file}.c -lm -lpthread -o "$out/t"
"$out/t"
