import { Platform } from "../types";
import type { InstagramMedia } from "./instagram.d";

const MATCH_RE =
  /^(?:https?:\/\/)?(?:[\w-]+\.)*instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?<ig_type>p|share|reels|reel)\/(?<ig_shortcode>[A-Za-z0-9-_]+)/;

const SHARE_RE = /^(?:https?:\/\/)?(?:[\w-]+\.)*instagram\.com\/share\/[^/?#]+/;
const STORY_RE =
  /^(?:https?:\/\/)?(?:[\w-]+\.)*instagram\.com\/stories\/(?<username>[A-Za-z0-9_.]+)\/(?<id>\d+)(?:[/?#]|$)/;

export const Instagram: Platform<"Instagram", InstagramMedia, {}> = {
  type: "Instagram",
  async match(url, env) {
    const story = url.match(STORY_RE)?.groups;
    if (story) return `stories/${story.username}/${story.id}`;

    if (SHARE_RE.test(url)) {
      if (!url.startsWith("http://") && !url.startsWith("https://")) url = `https://${url}`;
      const req = await fetch(url.endsWith("/") ? url : `${url}/`, {
        redirect: "follow",
        headers: {
          "User-Agent": env?.EMBED_USER_AGENT ?? "curl/8.7.1",
        },
      });
      url = req.url;
    }

    const groups = url.match(MATCH_RE)?.groups;
    if (!groups) return null;
    return `${groups.ig_type === "reels" ? "reel" : groups.ig_type}/${groups.ig_shortcode}`;
  },
  async fetch(id, env) {
    const [type, code, storyId] = id.includes("/") ? id.split("/") : ["p", id];
    const isStory = type === "stories";
    if (isStory && (!storyId || !/^[A-Za-z0-9_.]+$/.test(code) || !/^\d+$/.test(storyId))) {
      throw { code: 400, message: "Invalid Instagram story ID" };
    }

    let shortcode = code;
    if (isStory) {
      shortcode = "";
      for (let numericId = BigInt(storyId); numericId > 0n; numericId /= 64n) {
        shortcode =
          "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[
            Number(numericId % 64n)
          ] + shortcode;
      }
    }
    if (!/^[A-Za-z0-9_-]+$/.test(shortcode)) {
      throw { code: 400, message: "Invalid Instagram shortcode" };
    }

    const response = await (env?.INSTAGRAM_FETCH ?? fetch)(
      `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
      {
        redirect: "manual",
        headers: {
          "User-Agent": env?.EMBED_USER_AGENT ?? "curl/8.7.1",
          Accept: "text/html",
          "Accept-Language": "en-US,en;q=0.5",
        },
      },
    );
    if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) {
      await response.body?.cancel();
      throw {
        code:
          response.ok || (response.status >= 300 && response.status < 400) ? 502 : response.status,
        reason:
          response.status === 404
            ? isStory
              ? "instagram.story_unavailable"
              : "instagram.post_unavailable"
            : "instagram.media_unavailable",
        message: "Instagram embed request failed",
      };
    }

    // SAFETY: The public embed response is checked for matching media and author below.
    const media = (await response.json()) as InstagramMedia;
    if (
      !media ||
      media.shortcode !== shortcode ||
      !media.owner?.username ||
      media.owner.is_private === true ||
      !(media.edge_sidecar_to_children?.edges.map(({ node }) => node) ?? [media]).some(
        (item) => item.video_url || (!item.is_video && item.display_url),
      ) ||
      (isStory &&
        (media.id !== storyId ||
          media.owner.username.toLowerCase() !== code.toLowerCase() ||
          media.product_type !== "story"))
    ) {
      throw {
        code: 404,
        reason: isStory ? "instagram.story_unavailable" : "instagram.post_unavailable",
        message: "Instagram media is unavailable",
      };
    }
    return media;
  },
  async transform(raw) {
    const path =
      raw.product_type === "story"
        ? `stories/${raw.owner.username}/${raw.id}`
        : `${raw.product_type === "clips" ? "reel" : "p"}/${raw.shortcode}`;

    return {
      platform: this.type,
      author: {
        name: raw.owner.full_name || raw.owner.username,
        handle: raw.owner.username,
        url: `https://www.instagram.com/${raw.owner.username}/`,
        avatar: raw.owner.profile_pic_url,
      },
      url: `https://www.instagram.com/${path}/`,
      text: raw.edge_media_to_caption?.edges[0]?.node.text,
      timestamp: raw.taken_at_timestamp ?? 0,
      stats: {
        likes: raw.edge_liked_by?.count,
        comments: raw.edge_media_to_comment?.count,
        views: raw.video_view_count,
      },
      media: (raw.edge_sidecar_to_children?.edges.map(({ node }) => node) ?? [raw])
        .filter((media) => media.video_url || (!media.is_video && media.display_url))
        .map((media) => ({
          url: media.video_url || media.display_url,
          type: media.video_url ? "video" : "photo",
          description: media.accessibility_caption ?? undefined,
        })),
    };
  },
} as const;
