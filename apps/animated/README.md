# Animated

Converts direct HTTPS H.264/H.265 video URLs to looping animated WebP with Hono on Cloudflare Workers.

`GET /convert.webp?url=<https-video-url>`

Output keeps every source frame, frame timing, and aspect ratio, with the longest side capped at 1000 pixels. WebP quality is 70. Compatible limited-range YUV frames encode directly; other color formats convert through RGBA. Results cache for seven days; `force=1` regenerates them and disables browser caching for that response.

Sources are limited to 8 MB, 2.5 megapixels, 300 frames, and 30 seconds. Conversion can still exceed the Workers Free CPU budget for heavier inputs.

The compiled encoder is committed at `src/webp.wasm`. GitHub-connected Cloudflare builds only need `pnpm --filter @embedly/animated deploy` from the repository root.

To rebuild the encoder locally, install CMake, Ninja, Make, and WASI SDK, then run:

```sh
WASI_SDK_PATH=/path/to/wasi-sdk pnpm --filter @embedly/animated build:wasm
```

The build downloads libwebp 1.6.0. Decoder artifacts are pinned through `@safewords/wasm-h26x` in `package.json`.

Video encoding powered by Rivet. Decoder wrapper: Apache-2.0; decoder/container core: Open Encoding Attribution License 1.0. See `licenses/` for the carried notices and license texts. WebP encoding uses libwebp's BSD license.
