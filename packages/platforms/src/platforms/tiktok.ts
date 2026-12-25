import { NormalizedPost, Platform } from "../types";
import type { TikTokItem, TikTokPlayerResponse } from "./tiktok.d";

const MATCH_RE = /^(?:https?:\/\/)?(?:[\w-]+\.)*tiktok\.com(?:\/|$)/;

const FOLLOWUP_RE =
  /^https:\/\/(?:m|www|vm)?\.?tiktok\.com\/(?<tiktok_user>@(?:[\w.-]+)?)\/(?<tiktok_type>video|photo)\/(?<tiktok_id>\d+)/;

async function parseMedia(raw: TikTokItem): Promise<NormalizedPost["media"]> {
  if (raw.image_post_info) {
    return raw.image_post_info.images.flatMap((image) => {
      const url = image.display_image?.url_list?.[0];
      return url ? [{ url, type: "image" }] : [];
    });
  }

  const urls = raw.video_info?.url_list ?? [];
  if (urls.length === 0) return [];

  for (const url of urls) {
    try {
      const video = await fetch(url, {
        redirect: "follow",
        headers: { Range: "bytes=0-0" },
      });
      await video.body?.cancel();
      if (video.ok && video.headers.get("Content-Type")?.startsWith("video/")) {
        return [{ url: video.url, type: "video" }];
      }
    } catch {
      continue;
    }
  }
  return [{ url: urls[0], type: "video" }];
}

export const TikTok: Platform<"TikTok", TikTokItem, {}> = {
  type: "TikTok",
  async match(url, env) {
    const match = url.match(MATCH_RE);
    if (!match) return null;
    const canonical = url.match(FOLLOWUP_RE)?.groups;
    if (canonical) {
      return `${canonical.tiktok_user}/${canonical.tiktok_type}/${canonical.tiktok_id}`;
    }
    const req = await fetch(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": env?.EMBED_USER_AGENT ?? "curl/8.7.1",
      },
    });

    const groups = req.url.match(FOLLOWUP_RE)?.groups;
    await req.body?.cancel();
    if (!groups) return null;
    const { tiktok_user, tiktok_type, tiktok_id } = groups;
    return `${tiktok_user}/${tiktok_type}/${tiktok_id}`;
  },
  async fetch(id, env) {
    const tiktok_id = id.split("/")[2];
    const url = new URL("https://www.tiktok.com/player/api/v1/items");
    url.searchParams.set("item_ids", tiktok_id);
    url.searchParams.set("language", "en-US");
    url.searchParams.set("aid", "1988");
    url.searchParams.set("data_source", "web_core");

    const headers = new Headers({
      "User-Agent": env?.EMBED_USER_AGENT ?? "curl/8.7.1",
      Referer: `https://www.tiktok.com/player/v1/${tiktok_id}`,
      "agw-js-conv": "str",
    });

    let retriedForbidden = false;
    for (;;) {
      const resp = await fetch(url, { method: "GET", headers });
      if (!resp.ok) {
        if (resp.status === 403 && !retriedForbidden) {
          retriedForbidden = true;
          await resp.body?.cancel();
          continue;
        }
        throw { code: resp.status, message: resp.statusText };
      }

      // SAFETY: TikTok player payload is checked against live video, photo, and error responses.
      const data = (await resp.json()) as TikTokPlayerResponse;
      if (data.status_code === 40302 && !headers.has("X-TT-Embed-Token")) {
        const embed = await fetch(`https://www.tiktok.com/embed/v2/${tiktok_id}`, {
          headers: {
            "User-Agent": env?.EMBED_USER_AGENT ?? "curl/8.7.1",
            Referer: "https://embedly.embed.team/",
          },
        });
        if (!embed.ok) throw { code: embed.status, message: embed.statusText };
        const token = (await embed.text()).match(/"embedToken":"([^"]+)"/)?.[1];
        if (!token) throw { code: 502, message: "TikTok embed token missing" };
        headers.set("X-TT-Embed-Token", token);
        continue;
      }

      const item = data.items?.find((item) => item.id_str === tiktok_id);
      if (!item) {
        const result = data.results?.find((result) => result.id_str === tiktok_id);
        if (result?.code === "nil_core_data") {
          throw {
            code: 404,
            reason: "tiktok.post_unavailable",
            message: data.status_msg || result.code,
          };
        }
        throw {
          code: data.status_code || 500,
          message: data.status_msg || (result?.code ?? "TikTok player API returned no item data"),
        };
      }
      return item;
    }
  },
  async transform(raw) {
    const id = raw.id_str;
    const handle = raw.author_info.unique_id;
    const type = raw.image_post_info ? "photo" : "video";
    return {
      platform: this.type,
      author: {
        name: raw.author_info.nickname,
        avatar: raw.author_info.avatar_url_list[0],
        handle,
        url: `https://tiktok.com/@${handle}`,
      },
      timestamp: raw.create_time ?? Number(BigInt(id) >> 32n),
      url: `https://tiktok.com/@${handle}/${type}/${id}`,
      text: raw.desc,
      media: await parseMedia(raw),
      stats: {
        comments: raw.statistics_info.comment_count,
        reposts: raw.statistics_info.share_count,
        likes: raw.statistics_info.digg_count,
      },
    };
  },
} as const;
