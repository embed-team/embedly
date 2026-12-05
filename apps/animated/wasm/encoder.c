#include <stdint.h>
#include <stdlib.h>
#include "webp/encode.h"
#include "webp/mux.h"

static WebPAnimEncoder *encoder;
static WebPConfig config;
static WebPData output;
static uint8_t *pixels;
static int width;
static int height;
static int output_width;
static int output_height;

int begin(int source_width, int source_height, int target_width, int target_height) {
    width = source_width;
    height = source_height;
    output_width = target_width;
    output_height = target_height;
    pixels = malloc((size_t)width * height * 4);
    if (!pixels) return 1;
    WebPAnimEncoderOptions options;
    if (!WebPAnimEncoderOptionsInit(&options) || !WebPConfigInit(&config)) return 1;
    options.anim_params.loop_count = 0;
    config.quality = 80;
    config.method = 0;
    encoder = WebPAnimEncoderNew(output_width, output_height, &options);
    return encoder ? 0 : 1;
}

uint8_t *rgba(void) { return pixels; }

int add(int timestamp) {
    WebPPicture frame;
    if (!WebPPictureInit(&frame)) return 1;
    frame.use_argb = 1;
    frame.width = width;
    frame.height = height;
    int ok = WebPPictureImportRGBA(&frame, pixels, width * 4);
    if (ok && (width != output_width || height != output_height)) {
        ok = WebPPictureRescale(&frame, output_width, output_height);
    }
    if (ok) ok = WebPAnimEncoderAdd(encoder, &frame, timestamp, &config);
    WebPPictureFree(&frame);
    return ok ? 0 : 1;
}

int finish(int timestamp) {
    if (!WebPAnimEncoderAdd(encoder, NULL, timestamp, NULL)) return 1;
    return WebPAnimEncoderAssemble(encoder, &output) ? 0 : 1;
}
uint8_t *output_data(void) { return (uint8_t *)output.bytes; }
int output_size(void) { return output.size; }
void close_encoder(void) {
    WebPDataClear(&output);
    WebPAnimEncoderDelete(encoder);
    free(pixels);
}
