/* A fragment shader whose sampler operand is replicated, as gallium's video compositor writes it
 * (create_frag_shader_yuv in vl_compositor_gfx.c). GLSL cannot swizzle a sampler. */
#include <stdio.h>
#include <string.h>

#include "tgsi/tgsi_text.h"
#include "vrend_shader.h"
#include "vrend_strbuf.h"

static const char text[] =
   "FRAG\n"
   "DCL IN[0], GENERIC[0], LINEAR\n"
   "DCL OUT[0], COLOR\n"
   "DCL SAMP[0]\n"
   "DCL SVIEW[0], 2D, FLOAT\n"
   "DCL TEMP[0]\n"
   "0: TEX TEMP[0].w, IN[0], SAMP[0].wwww, 2D\n"
   "1: MOV OUT[0], TEMP[0]\n"
   "2: END\n";

int main(void)
{
   static struct tgsi_token tokens[1024];
   static struct vrend_shader_key key;
   static struct vrend_shader_info info;
   static struct vrend_variable_shader_info variable;
   struct vrend_shader_cfg cfg = {.glsl_version = 330, .use_core_profile = 1, .use_integer = 1, .max_draw_buffers = 8};
   struct vrend_strarray glsl;

   key.fs.available_color_in_bits = 0;
   if (!tgsi_text_translate(text, tokens, 1024) || !strarray_alloc(&glsl, SHADER_MAX_STRINGS) ||
       !vrend_convert_shader(NULL, &cfg, tokens, 0, &key, &info, &variable, &glsl)) {
      puts("the shader was not translated");
      return 2;
   }
   bool bad = false;
   for (int i = 0; i < glsl.num_strings; i++) {
      fputs(glsl.strings[i].buf, stdout);
      bad |= strstr(glsl.strings[i].buf, "samp0.") != NULL;
   }
   puts(bad ? "FAIL: a swizzled sampler is no GLSL" : "PASS");
   return bad;
}
