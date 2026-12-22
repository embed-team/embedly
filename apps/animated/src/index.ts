import { EmbedlyErrors, EmbedlyLogs, formatLog, getErrorContext } from "@embedly/logging";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

import { convert } from "./convert";

const app = new Hono()
  .get("/convert.webp", async (c) => {
    const input = c.req.query("url");
    if (!input || !URL.canParse(input)) return c.text("Invalid source URL", 400);
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password) {
      return c.text("Source must be a public HTTPS URL without credentials", 400);
    }
    const cacheURL = new URL("/convert.webp", c.req.url);
    cacheURL.searchParams.set("url", url.href);
    const key = new Request(cacheURL);
    const force = c.req.query("force") === "1";
    if (!force) {
      const cached = await caches.default.match(key);
      if (cached) return cached;
    }

    const started = Date.now();
    const source = await fetch(url, {
      redirect: "manual",
      headers: { "Accept-Encoding": "identity" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!source.ok || !source.body) {
      await source.body?.cancel();
      throw new HTTPException(502, { message: `Source returned HTTP ${source.status}` });
    }
    let size = 0;
    const limited = source.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength;
          if (size > 8_000_000) throw new HTTPException(413, { message: "Source exceeds 8 MB" });
          controller.enqueue(chunk);
        },
      }),
    );
    const { output, width, height, frames } = convert(await new Response(limited).bytes());
    console.info(
      formatLog("info", EmbedlyLogs.AnimatedConvert, {
        source: "animated",
        input_bytes: size,
        output_bytes: output.byteLength,
        width,
        height,
        frames,
        duration_ms: Date.now() - started,
      }),
    );
    const response = new Response(output, {
      headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=604800" },
    });
    c.executionCtx.waitUntil(
      caches.default.put(key, response.clone()).catch((error) => {
        console.warn(
          formatLog("warn", EmbedlyErrors.CacheWriteFailed, {
            source: "animated",
            ...getErrorContext(error),
          }),
        );
      }),
    );
    if (force) response.headers.set("Cache-Control", "no-store");
    return response;
  })
  .onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    console.error(
      formatLog("error", EmbedlyErrors.PlatformTransformFailed, {
        source: "animated",
        ...getErrorContext(error),
      }),
    );
    return c.text("Animation conversion failed", 500);
  });

export default app;
