import type { InstagramMedia } from "@embedly/platforms";

interface InstagramWebMedia {
  pk: string;
  code: string;
  product_type?: string;
  taken_at: number;
  user: InstagramMedia["owner"];
  caption?: { text: string } | null;
  like_count?: number;
  comment_count?: number;
  play_count?: number;
  media_type: number;
  video_versions?: Array<{ url: string }>;
  image_versions2?: { candidates: Array<{ url: string }> };
  display_uri?: string;
  accessibility_caption?: string | null;
  carousel_media?: InstagramWebMedia[];
}

function fromWebMedia(raw: InstagramWebMedia, owner = raw.user): InstagramMedia {
  return {
    id: raw.pk,
    shortcode: raw.code,
    product_type: raw.product_type,
    taken_at_timestamp: raw.taken_at,
    owner,
    edge_media_to_caption: raw.caption
      ? { edges: [{ node: { text: raw.caption.text } }] }
      : undefined,
    edge_liked_by: raw.like_count == null ? undefined : { count: raw.like_count },
    edge_media_to_comment: raw.comment_count == null ? undefined : { count: raw.comment_count },
    video_view_count: raw.play_count,
    is_video: raw.media_type === 2,
    video_url: raw.video_versions?.[0]?.url,
    display_url: raw.image_versions2?.candidates[0]?.url ?? raw.display_uri ?? "",
    accessibility_caption: raw.accessibility_caption,
    edge_sidecar_to_children: raw.carousel_media
      ? { edges: raw.carousel_media.map((item) => ({ node: fromWebMedia(item, owner) })) }
      : undefined,
  };
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (
      request.method !== "GET" ||
      url.protocol !== "https:" ||
      url.hostname !== "www.instagram.com" ||
      !/^\/p\/[A-Za-z0-9_-]+\/embed\/captioned\/$/.test(url.pathname)
    ) {
      return new Response(null, { status: 400 });
    }

    const headers = new Headers(request.headers);
    headers.delete("Cookie");
    const response = await fetch(new Request(request, { headers, redirect: "manual" }));
    if (!response.ok) {
      const proxied = new Response(response.body, response);
      if (request.cf?.colo) proxied.headers.set("X-Embedly-Colo", request.cf.colo);
      return proxied;
    }

    let media: InstagramMedia | null | undefined;
    let chunks: string[] = [];
    const rewritten = new HTMLRewriter()
      .on("script", {
        element(element) {
          chunks = [];
          element.onEndTag(() => {
            const script = chunks.join("");
            if (!script.includes("PolarisEmbedSimple")) return;
            // Capture a JSON string including escaped quotes and backslashes, never execute JS.
            const context = script.match(/"contextJSON":("(?:[^"\\]|\\.)*")/)?.[1];
            if (!context) return;
            media = JSON.parse(JSON.parse(context)).gql_data?.shortcode_media;
          });
        },
        text(chunk) {
          chunks.push(chunk.text);
        },
      })
      .transform(response);
    await rewritten.body?.pipeTo(new WritableStream());

    const needsVideo =
      media &&
      (media.edge_sidecar_to_children?.edges.map(({ node }) => node) ?? [media]).some(
        (item) => item.is_video && !item.video_url,
      );
    if (media && (needsVideo || !((media.taken_at_timestamp ?? 0) > 0))) {
      const originalMedia = media;
      try {
        const shortcode = url.pathname.split("/")[2];
        headers.set("User-Agent", "Googlebot/2.1 (+http://www.google.com/bot.html)");
        const fallback = await fetch(`https://www.instagram.com/p/${shortcode}/`, {
          headers,
          redirect: "manual",
        });
        if (!fallback.ok) {
          const proxied = needsVideo ? new Response(fallback.body, fallback) : Response.json(media);
          if (!needsVideo) await fallback.body?.cancel();
          if (request.cf?.colo) proxied.headers.set("X-Embedly-Colo", request.cf.colo);
          return proxied;
        }

        const page = new HTMLRewriter()
          .on('script[type="application/json"][data-sjs]', {
            element(element) {
              chunks = [];
              element.onEndTag(() => {
                const script = chunks.join("");
                if (!script.includes("xig_polaris_media")) return;
                for (const item of JSON.parse(script).require?.[0]?.[3]?.[0]?.__bbox?.require ??
                  []) {
                  if (item[0] !== "RelayPrefetchedStreamCache") continue;
                  const candidate =
                    item[3]?.[1]?.__bbox?.result?.data?.xig_polaris_media?.if_not_gated_logged_out;
                  if (
                    candidate?.code === shortcode &&
                    candidate.pk === media?.id &&
                    candidate.user?.username === media?.owner?.username &&
                    candidate.user?.is_private === false &&
                    candidate.audience == null &&
                    candidate.custom_list_info == null
                  ) {
                    media = fromWebMedia(candidate);
                    break;
                  }
                }
              });
            },
            text(chunk) {
              chunks.push(chunk.text);
            },
          })
          .transform(fallback);
        await page.body?.pipeTo(new WritableStream());
      } catch (error) {
        if (needsVideo) throw error;
        media = originalMedia;
        console.warn("Instagram timestamp lookup failed", error);
      }
    }

    const proxied = media
      ? Response.json(media)
      : new Response(null, { status: media === null ? 404 : 502 });
    if (request.cf?.colo) proxied.headers.set("X-Embedly-Colo", request.cf.colo);
    return proxied;
  },
} satisfies ExportedHandler;
