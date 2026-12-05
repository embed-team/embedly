import {
  createProblem,
  EmbedlyErrors,
  EmbedlyLogs,
  getErrorContext,
  getRequestId,
  type EmbedlyErrorEvent,
  type LogContext,
} from "@embedly/logging";
import { Platforms } from "@embedly/platforms";
import { httpInstrumentationMiddleware } from "@hono/otel";
import { zValidator } from "@hono/zod-validator";
import { instrument, type ResolveConfigFn } from "@microlabs/otel-cf-workers";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { cors } from "hono/cors";
import { prettyJSON } from "hono/pretty-json";
import z from "zod";

import { version } from "../package.json";
import { log } from "./logging";

type ScrapeResponse = Awaited<ReturnType<(typeof Platforms)[keyof typeof Platforms]["transform"]>>;

interface ApiLogContext extends LogContext {
  request_id: string;
  trace_id?: string;
  span_id?: string;
  source: string;
  platform: string;
  post_id: string;
  force: boolean;
  cache_status: "skipped" | "miss" | "hit" | "read_error" | "stored" | "write_error";
  outcome: "success" | "error";
  status_code: number;
  error_type?: string;
  instagram_direct_error?: string;
  instagram_direct_status?: number;
  instagram_fetch_colo?: string;
  instagram_fetch_region?: string;
  instagram_fetch_status?: number;
  instagram_public_status?: number;
  instagram_public_error?: string;
  duration_ms?: number;
}

async function fetchInstagram(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  env: CloudflareBindings,
  logContext: ApiLogContext,
) {
  const url = new URL(input instanceof Request ? input.url : input);
  const isPublic = /^\/(?:p|reel)\//.test(url.pathname);
  if (!isPublic) {
    const directResponse = await trace
      .getTracer("instagram")
      .startActiveSpan("instagram.direct", async (span) => {
        try {
          const response = await fetch(input, init);
          logContext.instagram_direct_status = response.status;
          if (response.status !== 429 && response.status < 500) return response;

          span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${response.status}` });
          await response.body?.cancel();
        } catch (cause) {
          const error = getErrorContext(cause).error_message;
          logContext.instagram_direct_error = error;
          span.recordException(error);
          span.setStatus({ code: SpanStatusCode.ERROR, message: error });
        } finally {
          span.end();
        }
      });
    if (directResponse) return directResponse;
  }

  const fetchers = [
    ["us-west", env.INSTAGRAM_FETCH_US_WEST],
    ["us-east", env.INSTAGRAM_FETCH_US_EAST],
    ["eu-west", env.INSTAGRAM_FETCH_EU_WEST],
  ] as const;
  const [region, fetcher] = fetchers[Math.floor(Math.random() * fetchers.length)];
  logContext.instagram_fetch_region = region;
  const response = await fetcher.fetch(new Request(input, init));
  logContext.instagram_fetch_status = response.status;
  logContext.instagram_fetch_colo = response.headers.get("X-Embedly-Colo") ?? undefined;
  return response;
}

const config: ResolveConfigFn<CloudflareBindings> = (env) => {
  if (!env.OTEL_ENDPOINT) throw new Error("OTEL_ENDPOINT is required.");

  return {
    exporter: { url: env.OTEL_ENDPOINT },
    service: { name: "embedly-api", version },
  };
};

async function verifyProxyURL(url: string, signature: string, secret: string) {
  if (!/^[a-f\d]{64}$/i.test(signature)) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signatureBytes = Uint8Array.from(signature.match(/../g)!, (byte) =>
    Number.parseInt(byte, 16),
  );
  return crypto.subtle.verify("HMAC", key, signatureBytes, new TextEncoder().encode(url));
}

const app = new Hono<{ Bindings: CloudflareBindings }>()
  .use("*", httpInstrumentationMiddleware())
  .use(cors())
  .use(prettyJSON())
  .get("/health", (c) => {
    return c.json({ version }, 200);
  })
  .get("/api/_image", async (c) => {
    const url = c.req.query("url");
    const signature = c.req.query("sig");
    if (!url || !signature) return c.body(null, 400);
    if (!(await verifyProxyURL(url, signature, c.env.AUTH_SECRET))) return c.body(null, 403);

    const sourceURL = new URL(url);
    if (sourceURL.protocol !== "http:" && sourceURL.protocol !== "https:") {
      return c.body(null, 400);
    }

    const response = await fetch(sourceURL, {
      cf: { image: { fit: "scale-down", width: 12_000 } },
    });
    const contentType = response.headers.get("Content-Type");
    if (!response.ok || !contentType?.startsWith("image/")) return c.body(null, 502);

    return new Response(response.body, {
      status: response.status,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=3600",
      },
    });
  })
  .on(["GET", "HEAD"], "/api/_media", async (c) => {
    const url = c.req.query("url");
    const signature = c.req.query("sig");
    if (!url || !signature) return c.body(null, 400);
    if (!(await verifyProxyURL(url, signature, c.env.AUTH_SECRET))) return c.body(null, 403);
    if (!URL.canParse(url)) return c.body(null, 400);

    const sourceURL = new URL(url);
    if (sourceURL.protocol !== "http:" && sourceURL.protocol !== "https:") {
      return c.body(null, 400);
    }

    const requestHeaders = new Headers({ "Accept-Encoding": "identity" });
    for (const name of ["Range", "If-Range"]) {
      const value = c.req.header(name);
      if (value) requestHeaders.set(name, value);
    }
    const response = await fetch(sourceURL, {
      method: c.req.method,
      headers: requestHeaders,
    });
    const contentType = response.headers.get("Content-Type");
    if (
      response.status !== 416 &&
      (!response.ok || (!contentType?.startsWith("video/") && !contentType?.startsWith("image/")))
    ) {
      await response.body?.cancel();
      return c.body(null, 502);
    }

    const headers = new Headers();
    for (const name of [
      "Content-Type",
      "Content-Length",
      "Content-Range",
      "Accept-Ranges",
      "Cache-Control",
      "ETag",
      "Last-Modified",
    ]) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  })
  .use("/platforms/scrape", (c, next) => {
    const bearer = bearerAuth({ token: c.env.AUTH_SECRET });
    return bearer(c, next);
  })
  .post(
    "/platforms/scrape",
    zValidator(
      "json",
      z.object({ platform: z.string(), id: z.string(), force: z.boolean().optional() }),
    ),
    async (c) => {
      const startedAt = Date.now();
      const { id, platform, force } = c.req.valid("json");
      const isStory = platform === "Instagram" && id.startsWith("stories/");
      const requestId = getRequestId(c.req.raw);
      const spanContext = trace.getActiveSpan()?.spanContext();
      const logContext: ApiLogContext = {
        request_id: requestId,
        trace_id: spanContext?.traceId,
        span_id: spanContext?.spanId,
        source: c.req.header("X-Embedly-Source") ?? "api",
        platform,
        post_id: id,
        force: force ?? false,
        cache_status: force || isStory || platform === "Music" ? "skipped" : "miss",
        outcome: "success",
        status_code: 200,
      };

      try {
        const cache = c.env.CACHE;
        const cacheKey = `${platform}:${id}`;
        if (!force && !isStory && platform !== "Music") {
          try {
            const cachedItem = await cache.get<ScrapeResponse>(cacheKey, "json");
            if (cachedItem) {
              logContext.cache_status = "hit";
              return c.json(cachedItem, 200);
            }
          } catch (cause) {
            logContext.cache_status = "read_error";
            c.executionCtx.waitUntil(
              log(c.env.OTEL_ENDPOINT, "warn", EmbedlyErrors.CacheReadFailed, {
                ...logContext,
                ...getErrorContext(cause),
              }),
            );
          }
        }

        if (!Object.hasOwn(Platforms, platform)) {
          const problem = createProblem(EmbedlyErrors.NoMatchesFound, {
            request_id: requestId,
            context: logContext,
            detail: `No supported platform matched ${platform}.`,
          });
          Object.assign(logContext, {
            outcome: "error",
            status_code: problem.status,
            error_type: problem.type,
          });
          return c.json(problem, problem.status);
        }
        // oxlint-disable-next-line import/namespace -- SAFETY: Object.hasOwn verified this registry key.
        const p = Platforms[platform as keyof typeof Platforms];

        let raw: unknown;
        try {
          if (platform === "Instagram" && !isStory) {
            const [type, shortcode] = id.includes("/") ? id.split("/") : ["p", id];
            try {
              const response = await fetchInstagram(
                `https://www.instagram.com/${type === "reels" ? "reel" : type}/${shortcode}/`,
                {
                  redirect: "manual",
                  headers: {
                    "User-Agent": c.env.EMBED_USER_AGENT,
                    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "en-US,en;q=0.5",
                  },
                },
                c.env,
                logContext,
              );
              logContext.instagram_public_status = response.status;
              if (
                response.ok &&
                response.headers.get("Content-Type")?.includes("application/json")
              ) {
                raw = await response.json();
              } else {
                await response.body?.cancel();
              }
            } catch (cause) {
              logContext.instagram_public_error = getErrorContext(cause).error_message;
            }
          }
          raw ??= await p.fetch(id, {
            MUSIC_FETCH: (input, init) => {
              const request = new Request(input, init);
              if (force) request.headers.set("Cache-Control", "no-cache");
              return c.env.MUSIC.fetch(request);
            },
            EMBED_USER_AGENT: c.env.EMBED_USER_AGENT,
            INSTAGRAM_COOKIE: c.env.INSTAGRAM_COOKIE,
            INSTAGRAM_FETCH:
              platform === "Instagram"
                ? (input, init) => fetchInstagram(input, init, c.env, logContext)
                : undefined,
            FACEBOOK_MARKETPLACE_COOKIE: c.env.FACEBOOK_MARKETPLACE_COOKIE,
            TRUTH_SOCIAL_ACCESS_TOKEN: c.env.TRUTH_SOCIAL_ACCESS_TOKEN,
            REDDIT_COOKIE: c.env.REDDIT_COOKIE,
          });
        } catch (cause) {
          const errorContext = getErrorContext(cause);
          let event: EmbedlyErrorEvent = EmbedlyErrors.PlatformFetchFailed;
          if (platform === "Instagram") {
            if (errorContext.upstream_reason === "instagram.story_auth_required") {
              event = EmbedlyErrors.InstagramStoryAuthRequired;
            } else if (errorContext.upstream_reason === "instagram.story_unavailable") {
              event = EmbedlyErrors.InstagramStoryUnavailable;
            } else if (errorContext.upstream_reason === "instagram.age_restricted") {
              event = EmbedlyErrors.InstagramAgeRestricted;
            } else if (errorContext.upstream_reason === "instagram.post_unavailable") {
              event = EmbedlyErrors.InstagramPostUnavailable;
            } else if (errorContext.upstream_reason === "instagram.media_unavailable") {
              event = EmbedlyErrors.InstagramMediaUnavailable;
            }
          }
          const problem = createProblem(event, {
            request_id: requestId,
            context: { ...logContext, ...errorContext },
          });
          Object.assign(logContext, errorContext, {
            outcome: "error",
            status_code: problem.status,
            error_type: problem.type,
          });
          return c.json(problem, problem.status);
        }

        let data: ScrapeResponse;
        try {
          // SAFETY: raw came from this platform's fetch implementation.
          data = await p.transform(raw as any, { animatedBaseURL: c.env.ANIMATED_URL });
        } catch (cause) {
          const problem = createProblem(EmbedlyErrors.PlatformTransformFailed, {
            request_id: requestId,
            context: { ...logContext, ...getErrorContext(cause) },
          });
          Object.assign(logContext, getErrorContext(cause), {
            outcome: "error",
            status_code: problem.status,
            error_type: problem.type,
          });
          return c.json(problem, problem.status);
        }

        if (!isStory && platform !== "Music") {
          try {
            await cache.put(cacheKey, JSON.stringify(data), {
              expirationTtl: 60 * 60 * 24,
            });
            logContext.cache_status = "stored";
          } catch (cause) {
            logContext.cache_status = "write_error";
            c.executionCtx.waitUntil(
              log(c.env.OTEL_ENDPOINT, "warn", EmbedlyErrors.CacheWriteFailed, {
                ...logContext,
                ...getErrorContext(cause),
              }),
            );
          }
        }

        return c.json(data, 200);
      } catch (cause) {
        const problem = createProblem(EmbedlyErrors.ApiUnexpectedResponse, {
          request_id: requestId,
          context: { ...logContext, ...getErrorContext(cause) },
        });
        Object.assign(logContext, getErrorContext(cause), {
          outcome: "error",
          status_code: problem.status,
          error_type: problem.type,
        });
        return c.json(problem, problem.status);
      } finally {
        logContext.duration_ms = Date.now() - startedAt;
        const level = logContext.outcome === "success" ? "info" : "error";
        c.executionCtx.waitUntil(
          log(c.env.OTEL_ENDPOINT, level, EmbedlyLogs.ApiScrape, logContext),
        );
      }
    },
  );

export default instrument(app, config);
export type AppType = typeof app;
