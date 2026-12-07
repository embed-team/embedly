import { WASI, File, OpenFile, ConsoleStdout } from "@bjorn3/browser_wasi_shim";
import { H26xDecoder, initSync } from "@safewords/wasm-h26x/pkg/simd/wasm_h26x.js";
import decoderModule from "@safewords/wasm-h26x/pkg/simd/wasm_h26x_bg.wasm";
import { HTTPException } from "hono/http-exception";

import encoderModule from "./webp.wasm";

interface WebPExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  begin(width: number, height: number, outputWidth: number, outputHeight: number): number;
  rgba(): number;
  plane(index: number): number;
  stride(index: number): number;
  add(timestamp: number, directYuv: number): number;
  finish(timestamp: number): number;
  output_data(): number;
  output_size(): number;
  close_encoder(): void;
}

const decoded = initSync({ module: decoderModule });

export function convert(input: Uint8Array) {
  const decoder = new H26xDecoder(1, 1);
  const wasi = new WASI(
    [],
    [],
    [
      new OpenFile(new File([])),
      ConsoleStdout.lineBuffered((line) => console.info(line)),
      ConsoleStdout.lineBuffered((line) => console.error(line)),
    ],
  );
  const instance = new WebAssembly.Instance(encoderModule, {
    wasi_snapshot_preview1: wasi.wasiImport,
  });
  // SAFETY: exports match the committed encoder.c and its WASM build command.
  const encoder = instance.exports as WebPExports;
  wasi.initialize({ exports: encoder });
  try {
    try {
      decoder.setSourceContainer(input);
    } catch (error) {
      throw new HTTPException(422, { message: "Unsupported or invalid video", cause: error });
    }
    const sourceWidth = decoder.width();
    const sourceHeight = decoder.height();
    if (sourceWidth <= 0 || sourceHeight <= 0) {
      throw new HTTPException(422, { message: "Source has no supported video track" });
    }
    if (
      sourceWidth * sourceHeight > 2_500_000 ||
      decoder.frameCountHint() > 300 ||
      decoder.durationHint() > 30
    ) {
      throw new HTTPException(413, {
        message: "Source exceeds 2.5 megapixels, 300 frames, or 30 seconds",
      });
    }
    const ratio = Math.min(1, 1000 / Math.max(sourceWidth, sourceHeight));
    const width = Math.round(sourceWidth * ratio);
    const height = Math.round(sourceHeight * ratio);
    if (encoder.begin(sourceWidth, sourceHeight, width, height))
      throw new Error("WebP initialization failed");
    const timeBase = decoder.timeBaseNum() / decoder.timeBaseDen();
    let firstPTS: number | undefined;
    let timestamp = 0;
    let lastDuration = decoder.frameRateHint() > 0 ? 1000 / decoder.frameRateHint() : 0;
    let frames = 0;
    while (!decoder.finished()) {
      decoder.runUntilFull();
      while (decoder.nextFrame()) {
        if (decoder.frameWidth() !== sourceWidth || decoder.frameHeight() !== sourceHeight) {
          throw new HTTPException(422, { message: "Source changes dimensions during playback" });
        }
        firstPTS ??= decoder.framePts();
        const nextTimestamp = Math.round((decoder.framePts() - firstPTS) * timeBase * 1000);
        if (
          !Number.isFinite(nextTimestamp) ||
          (frames > 0 && nextTimestamp <= timestamp) ||
          nextTimestamp > 30_000 ||
          frames >= 300
        ) {
          throw new HTTPException(422, { message: "Source has invalid or excessive frame timing" });
        }
        if (frames) lastDuration = nextTimestamp - timestamp;
        timestamp = nextTimestamp;
        // WebP's native YUV input is limited-range BT.601; convert other formats through RGBA.
        const directYuv =
          decoder.frameBitDepth() === 8 &&
          decoder.frameLayout() === 1 &&
          !decoder.frameFullRange() &&
          [2, 5, 6].includes(decoder.frameMatrix());
        if (directYuv) {
          const source = new Uint8Array(decoded.memory.buffer);
          const target = new Uint8Array(encoder.memory.buffer);
          const frame = decoder.framePtr();
          for (let plane = 0; plane < 3; plane++) {
            const offset = frame + decoder.planeOffset(plane);
            const sourceStride = decoder.planeStride(plane);
            const targetOffset = encoder.plane(plane);
            const targetStride = encoder.stride(plane);
            const planeWidth = decoder.planeWidth(plane);
            const planeHeight = decoder.planeHeight(plane);
            for (let row = 0; row < planeHeight; row++) {
              const start = offset + row * sourceStride;
              target.set(
                source.subarray(start, start + planeWidth),
                targetOffset + row * targetStride,
              );
            }
          }
        } else {
          const rgba = decoder.convertToRgba();
          new Uint8Array(encoder.memory.buffer).set(
            new Uint8Array(decoded.memory.buffer, rgba, decoder.rgbaLen()),
            encoder.rgba(),
          );
        }
        if (encoder.add(timestamp, Number(directYuv)))
          throw new Error("WebP frame encoding failed");
        frames++;
      }
    }
    const duration = Math.round(decoder.durationHint() * 1000);
    const end = duration > timestamp ? duration : Math.round(timestamp + lastDuration);
    if (!frames || !Number.isFinite(end) || end <= timestamp || end > 30_000) {
      throw new HTTPException(422, { message: "Source has no valid animation timing" });
    }
    if (encoder.finish(end)) throw new Error("WebP finalization failed");
    const output = new Uint8Array(
      encoder.memory.buffer,
      encoder.output_data(),
      encoder.output_size(),
    ).slice();
    return { output, width, height, frames };
  } finally {
    decoder.free();
    encoder.close_encoder();
  }
}
