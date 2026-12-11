// Minimal persistent WebP-to-RGB decoder using system libwebpdecoder.
// Protocol over stdin/stdout:
//   Request:  uint32_le path_len + utf8 path bytes
//   Response: uint32_le width + uint32_le height + (width * height * 3) RGB bytes
//             (width=0, height=0 on decode failure)
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <webp/decode.h>

static int read_exact(void *buf, size_t n) {
  return fread(buf, 1, n, stdin) == n;
}

int main(void) {
  uint32_t path_len = 0;
  while (read_exact(&path_len, 4)) {
    if (path_len == 0 || path_len > 65535) break;
    char *path = (char *)malloc(path_len + 1);
    if (!path) break;
    if (!read_exact(path, path_len)) { free(path); break; }
    path[path_len] = '\0';

    uint32_t wh[2] = {0, 0};
    FILE *f = fopen(path, "rb");
    free(path);
    if (!f) {
      fwrite(wh, 4, 2, stdout);
      fflush(stdout);
      continue;
    }
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    uint8_t *data = (sz > 0) ? (uint8_t *)malloc((size_t)sz) : NULL;
    if (!data || fread(data, 1, (size_t)sz, f) != (size_t)sz) {
      free(data);
      fclose(f);
      fwrite(wh, 4, 2, stdout);
      fflush(stdout);
      continue;
    }
    fclose(f);

    int w = 0, h = 0;
    uint8_t *rgb = WebPDecodeRGB(data, (size_t)sz, &w, &h);
    free(data);
    if (!rgb || w <= 0 || h <= 0) {
      if (rgb) WebPFree(rgb);
      fwrite(wh, 4, 2, stdout);
      fflush(stdout);
      continue;
    }
    wh[0] = (uint32_t)w;
    wh[1] = (uint32_t)h;
    fwrite(wh, 4, 2, stdout);
    fwrite(rgb, 1, (size_t)w * (size_t)h * 3, stdout);
    fflush(stdout);
    WebPFree(rgb);
  }
  return 0;
}
