#include <stdint.h>
#include <stdlib.h>
#include "webp/encode.h"
#include "webp/mux.h"

static WebPMux *mux;
static WebPConfig config;
static WebPData output;
static WebPMemoryWriter pending;
static WebPPicture yuv;
static int pending_timestamp;
static uint8_t *pixels;
static int width;
static int height;
static int output_width;
static int output_height;

static int push_frame(int duration) {
    WebPMuxFrameInfo frame = {0};
    frame.bitstream.bytes = pending.mem;
    frame.bitstream.size = pending.size;
    frame.duration = duration;
    frame.id = WEBP_CHUNK_ANMF;
    frame.blend_method = WEBP_MUX_NO_BLEND;
    int ok = WebPMuxPushFrame(mux, &frame, 1) == WEBP_MUX_OK;
    WebPMemoryWriterClear(&pending);
    return ok;
}

int begin(int source_width, int source_height, int target_width, int target_height) {
    width = source_width;
    height = source_height;
    output_width = target_width;
    output_height = target_height;
    pixels = malloc((size_t)width * height * 4);
    if (!pixels) return 1;
    if (!WebPConfigInit(&config) || !WebPPictureInit(&yuv)) return 1;
    config.quality = 70;
    config.method = 0;
    yuv.width = width;
    yuv.height = height;
    if (!WebPPictureAlloc(&yuv)) return 1;
    mux = WebPMuxNew();
    WebPMuxAnimParams params = {0};
    return mux && WebPMuxSetAnimationParams(mux, &params) == WEBP_MUX_OK ? 0 : 1;
}

uint8_t *rgba(void) { return pixels; }
uint8_t *plane(int index) { return index == 0 ? yuv.y : index == 1 ? yuv.u : yuv.v; }
int stride(int index) { return index == 0 ? yuv.y_stride : yuv.uv_stride; }

int add(int timestamp, int direct_yuv) {
    if (pending.mem && !push_frame(timestamp - pending_timestamp)) return 1;
    WebPPicture frame;
    if (!WebPPictureInit(&frame)) return 1;
    frame.use_argb = 1;
    frame.width = width;
    frame.height = height;
    int resized = width != output_width || height != output_height;
    int ok = direct_yuv ? (!resized || WebPPictureCopy(&yuv, &frame))
                        : WebPPictureImportRGBA(&frame, pixels, width * 4);
    if (ok && resized) {
        ok = WebPPictureRescale(&frame, output_width, output_height);
    }
    if (ok) {
        WebPPicture *picture = direct_yuv && !resized ? &yuv : &frame;
        WebPMemoryWriterInit(&pending);
        picture->writer = WebPMemoryWrite;
        picture->custom_ptr = &pending;
        ok = WebPEncode(&config, picture);
        pending_timestamp = timestamp;
    }
    WebPPictureFree(&frame);
    return ok ? 0 : 1;
}

int finish(int timestamp) {
    if (!push_frame(timestamp - pending_timestamp)) return 1;
    return WebPMuxAssemble(mux, &output) == WEBP_MUX_OK ? 0 : 1;
}
uint8_t *output_data(void) { return (uint8_t *)output.bytes; }
int output_size(void) { return output.size; }
void close_encoder(void) {
    WebPDataClear(&output);
    WebPMuxDelete(mux);
    WebPMemoryWriterClear(&pending);
    WebPPictureFree(&yuv);
    free(pixels);
}
