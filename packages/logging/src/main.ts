export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogValue = string | number | boolean | null | undefined;
export type LogContext = Record<string, LogValue>;

export interface ErrorContext extends LogContext {
  error_name?: string;
  error_message?: string;
  upstream_status?: LogValue;
  upstream_message?: LogValue;
  upstream_reason?: LogValue;
}

export interface EmbedlyEvent {
  type: string;
  title: string;
  detail: string;
}

export interface EmbedlyErrorEvent extends EmbedlyEvent {
  status: 400 | 401 | 403 | 404 | 500 | 502;
}

export interface EmbedlyProblem {
  type: string;
  title: string;
  detail: string;
  status: EmbedlyErrorEvent["status"];
  request_id: string;
  context?: Record<string, string | number | boolean>;
}

export const EmbedlyErrors = {
  FeatureFlagFailed: {
    type: "feature_flag.failed",
    title: "Access check failed.",
    detail: "Could not check Marketplace access.",
    status: 502,
  },
  NoUrlsFound: {
    type: "embed.no_urls_found",
    title: "No URLs Found.",
    detail: "No links were found in the message.",
    status: 400,
  },
  NoMatchesFound: {
    type: "embed.no_matches_found",
    title: "No Matches Found.",
    detail: "No supported Embedly links were found.",
    status: 400,
  },
  NoMediaFound: {
    type: "embed.no_media_found",
    title: "No Media Found.",
    detail: "That post did not have media to display.",
    status: 400,
  },
  PlatformFetchFailed: {
    type: "platform.fetch_failed",
    title: "Failed to fetch post.",
    detail: "Embedly could not fetch that post from the platform.",
    status: 502,
  },
  InstagramAgeRestricted: {
    type: "instagram.age_restricted",
    title: "Age-restricted content.",
    detail: "Instagram requires login to view this post. Embedly can only access public posts.",
    status: 403,
  },
  InstagramStoryAuthRequired: {
    type: "instagram.story_auth_required",
    title: "Couldn't access this story.",
    detail: "Embedly's Instagram session is missing or expired.",
    status: 403,
  },
  InstagramStoryUnavailable: {
    type: "instagram.story_unavailable",
    title: "Story unavailable.",
    detail: "This story expired, was deleted, or isn't public.",
    status: 404,
  },
  InstagramPostUnavailable: {
    type: "instagram.post_unavailable",
    title: "Post unavailable.",
    detail: "Instagram isn't making this post available without login.",
    status: 404,
  },
  InstagramMediaUnavailable: {
    type: "platform.fetch_failed",
    title: "Couldn't load this post.",
    detail:
      "Instagram didn't provide public media for this post. It may require login or be unavailable.",
    status: 502,
  },
  PlatformTransformFailed: {
    type: "platform.transform_failed",
    title: "Failed to build post data.",
    detail: "Embedly could not prepare that post for Discord.",
    status: 500,
  },
  CacheReadFailed: {
    type: "cache.read_failed",
    title: "Failed to read cache.",
    detail: "Embedly could not read cached post data.",
    status: 500,
  },
  CacheWriteFailed: {
    type: "cache.write_failed",
    title: "Failed to write cache.",
    detail: "Embedly fetched the post but could not cache it.",
    status: 500,
  },
  ApiUnexpectedResponse: {
    type: "api.unexpected_response",
    title: "Unexpected API response.",
    detail: "Embedly received an unexpected response from its API.",
    status: 500,
  },
  DiscordSendFailed: {
    type: "discord.send_failed",
    title: "Failed to send message.",
    detail: "Embedly could not send a response to Discord.",
    status: 500,
  },
  DeleteFailed: {
    type: "discord.delete_failed",
    title: "Deletion Failed.",
    detail:
      "Failed to delete the message.\n-# (This only works if you are the original poster or have `Manage Messages` permission.)",
    status: 403,
  },
  MessageCacheFailed: {
    type: "message_cache.failed",
    title: "Message cache failed.",
    detail: "Embedly could not update the message cache.",
    status: 500,
  },
  EmojiUploadFailed: {
    type: "emoji.upload_failed",
    title: "Emoji upload failed.",
    detail: "Embedly could not upload an application emoji.",
    status: 500,
  },
} as const satisfies Record<string, EmbedlyErrorEvent>;

export const EmbedlyLogs = {
  AnimatedConvert: {
    type: "animated.convert",
    title: "Animation converted.",
    detail: "Converted a source video to animated WebP.",
  },
  ApiScrape: {
    type: "api.scrape",
    title: "API scrape.",
    detail: "Handled API scrape request.",
  },
  EmbedRequest: {
    type: "embed.request",
    title: "Embed request.",
    detail: "Handled embed request.",
  },
  DeleteRequest: {
    type: "discord.delete_request",
    title: "Delete request.",
    detail: "Handled delete request.",
  },
  AutoDeleteSucceeded: {
    type: "discord.auto_delete_succeeded",
    title: "Embed auto-deleted.",
    detail: "Deleted Embedly responses for a deleted source message.",
  },
} as const satisfies Record<string, EmbedlyEvent>;

export function createProblem(
  event: EmbedlyErrorEvent,
  {
    request_id,
    context,
    detail,
    status,
  }: {
    request_id: string;
    context?: LogContext;
    detail?: string;
    status?: EmbedlyErrorEvent["status"];
  },
): EmbedlyProblem {
  const safeContext = getSafeContext(context);
  const problem: EmbedlyProblem = {
    type: event.type,
    title: event.title,
    detail: detail ?? event.detail,
    status: status ?? event.status,
    request_id,
  };
  if (Object.keys(safeContext).length > 0) problem.context = safeContext;
  return problem;
}

/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- External response validation requires runtime checks. */
export function isEmbedlyProblem(value: unknown): value is EmbedlyProblem {
  if (!value || typeof value !== "object") return false;
  return (
    "type" in value &&
    typeof value.type === "string" &&
    "title" in value &&
    typeof value.title === "string" &&
    "detail" in value &&
    typeof value.detail === "string" &&
    "status" in value &&
    typeof value.status === "number" &&
    "request_id" in value &&
    typeof value.request_id === "string"
  );
}
/* oxlint-enable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof */

export function formatDiscordError(problem: EmbedlyProblem) {
  return `**__${problem.title}__**\n${problem.detail}\n\n-# ${problem.type} - ${problem.request_id}`;
}

export function formatLog(_level: LogLevel, event: EmbedlyEvent, context?: LogContext) {
  const parts = [
    event.detail,
    `type=${event.type}`,
    ...Object.entries(getSafeContext(context)).map(
      ([key, value]) => `${key}=${formatValue(value)}`,
    ),
  ];
  return parts.join(" ");
}

/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- Thrown values have no contract. */
export function getErrorContext(error: unknown): ErrorContext {
  if (error instanceof Error) {
    return {
      error_name: error.name,
      error_message: error.message,
    };
  }

  if (error && typeof error === "object") {
    const context: ErrorContext = {};
    if ("code" in error) context.upstream_status = toLogValue(error.code);
    if ("status" in error) context.upstream_status = toLogValue(error.status);
    if ("message" in error) context.upstream_message = toLogValue(error.message);
    if ("reason" in error) context.upstream_reason = toLogValue(error.reason);
    if ("diagnostics" in error && error.diagnostics && typeof error.diagnostics === "object") {
      const fields = [
        "upstream_http_status",
        "upstream_url",
        "upstream_content_type",
        "upstream_html_length",
        "upstream_page_title",
        "upstream_listing_preloader",
        "upstream_photos_preloader",
        "upstream_listing_found",
        "upstream_photos_found",
      ];
      for (const [key, value] of Object.entries(error.diagnostics)) {
        if (fields.includes(key)) context[key] = toLogValue(value);
      }
    }
    return context;
  }

  return {
    error_message: String(error),
  };
}
/* oxlint-enable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof */

export function getRequestId(request: Request) {
  return request.headers.get("X-Embedly-Request-Id") ?? `request:${crypto.randomUUID()}`;
}

function getSafeContext(context?: LogContext) {
  const safeContext: Record<string, string | number | boolean> = {};
  if (!context) return safeContext;

  for (const [key, value] of Object.entries(context)) {
    if (value === undefined || value === null) continue;
    safeContext[key] = value;
  }

  return safeContext;
}

function formatValue(value: string | number | boolean) {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Non-string log values need serialization.
  if (typeof value !== "string") return String(value);
  if (/^[A-Za-z0-9._:@/-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- External error properties need runtime normalization. */
function toLogValue(value: unknown): LogValue {
  if (value === undefined || value === null) return value;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return String(value);
}
/* oxlint-enable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof */
