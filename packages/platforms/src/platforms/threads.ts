import type { NormalizedPost, Platform, PlatformHTMLRewriter } from "../types";
import type { ThreadsPost, ThreadsResponse } from "./threads.d";

declare const HTMLRewriter: { new (): PlatformHTMLRewriter };

const MATCH_RE =
  /^(?:https?:\/\/)?(?:[\w-]+\.)*threads\.(?:com|net)\/@.*\/post\/(?<thread_shortcode>[A-Za-z0-9-_]+)/;

const SHARE_RE = /^(?:https?:\/\/)?(?:[\w-]+\.)*threads\.(?:com|net)\/share\/[^/?#]+/;

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function parseMedia(raw: ThreadsPost): NormalizedPost["media"] {
  if (raw.carousel_media) {
    return raw.carousel_media.flatMap(parseMedia);
  }
  const video = raw.video_versions?.[0];
  if (video) {
    return [
      {
        url: video.url,
        type: "video",
        description: raw.accessibility_caption,
      },
    ];
  }
  const image = raw.image_versions2?.candidates?.[0];
  if (image) {
    return [
      {
        url: image.url,
        type: "photo",
        description: raw.accessibility_caption,
      },
    ];
  }
  return [];
}

export const Threads: Platform<
  "Threads",
  ThreadsPost[],
  {
    community_note?: string;
  }
> = {
  type: "Threads",
  async match(url, env) {
    if (SHARE_RE.test(url)) {
      const resp = await fetch(url.startsWith("http") ? url : `https://${url}`, {
        method: "HEAD",
        redirect: "follow",
        headers: {
          "User-Agent": env?.EMBED_USER_AGENT ?? "curl/8.7.1",
        },
      });
      url = resp.url;
    }

    const match = url.match(MATCH_RE);
    if (!match) return null;

    const { thread_shortcode } = match.groups!;
    const thread_id = thread_shortcode
      .split("")
      .reduce(
        (prev, curr) => prev * BigInt(alphabet.length) + BigInt(alphabet.indexOf(curr)),
        BigInt(0),
      );
    return thread_id.toString();
  },
  async fetch(id, env) {
    const sessionResp = await fetch("https://www.threads.com/", {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": env?.EMBED_USER_AGENT ?? "",
        "X-IG-App-ID": "238260118697367",
      },
    });
    if (!sessionResp.ok) {
      throw { code: sessionResp.status, message: sessionResp.statusText };
    }

    const csrfCookie = sessionResp.headers
      .getSetCookie()
      .find((line) => line.startsWith("csrftoken="));
    const csrfToken = csrfCookie
      ? decodeURIComponent(csrfCookie.split(";")[0].slice("csrftoken=".length))
      : undefined;

    let lsd: string | undefined;
    let chunks: string[] = [];
    try {
      const rewritten = new HTMLRewriter()
        .on('script[type="application/json"][data-sjs]', {
          element(element) {
            chunks = [];
            element.onEndTag(() => {
              if (lsd) return;
              const requireItem = JSON.parse(chunks.join("")).require?.find((item: any[]) =>
                item.includes("ScheduledServerJS"),
              );
              if (!requireItem) return;
              lsd = requireItem
                .at(-1)
                .map((item: any) => item.__bbox)
                .filter((item: any) => Object.hasOwn(item, "define"))[0]
                .define.filter((item: any[]) => item[0] === "LSD")[0]
                .filter((item: any) => Object.hasOwn(item, "token"))[0].token;
            });
          },
          text(chunk) {
            chunks.push(chunk.text);
          },
        })
        .transform(sessionResp);
      await rewritten.body?.pipeTo(new WritableStream());
      if (!lsd) throw new Error("Missing LSD token");
    } catch {
      throw {
        code: 500,
        message: "Threads page structure changed: missing data script",
      };
    }

    const body = new URLSearchParams({
      lsd,
      doc_id: "27268419409422049",
      server_timestamps: "true",
      variables: JSON.stringify({
        postID: id,
        sort_order: "TOP",
        __relay_internal__pv__BarcelonaIsLoggedInrelayprovider: false,
        __relay_internal__pv__BarcelonaHasPostAuthorNotifControlsrelayprovider: true,
        __relay_internal__pv__BarcelonaShouldShowFediverseM1Featuresrelayprovider: false,
        __relay_internal__pv__BarcelonaHasInlineReplyComposerrelayprovider: false,
        __relay_internal__pv__BarcelonaHasDearAlgoConsumptionrelayprovider: true,
        __relay_internal__pv__BarcelonaHasEventBadgerelayprovider: false,
        __relay_internal__pv__BarcelonaIsSearchDiscoveryEnabledrelayprovider: false,
        __relay_internal__pv__BarcelonaHasCommunitiesrelayprovider: true,
        __relay_internal__pv__BarcelonaHasGameScoreSharerelayprovider: true,
        __relay_internal__pv__BarcelonaHasPublicViewCountCardrelayprovider: true,
        __relay_internal__pv__BarcelonaHasCommunityEntityCardrelayprovider: false,
        __relay_internal__pv__BarcelonaHasScorecardCommunityrelayprovider: false,
        __relay_internal__pv__BarcelonaHasMusicrelayprovider: true,
        __relay_internal__pv__BarcelonaHasNewspaperLinkStylerelayprovider: false,
        __relay_internal__pv__BarcelonaHasMessagingrelayprovider: false,
        __relay_internal__pv__BarcelonaHasGhostPostEmojiActivationrelayprovider: false,
        __relay_internal__pv__BarcelonaOptionalCookiesEnabledrelayprovider: true,
        __relay_internal__pv__BarcelonaHasDearAlgoWebProductionrelayprovider: false,
        __relay_internal__pv__BarcelonaIsCrawlerrelayprovider: false,
        __relay_internal__pv__BarcelonaHasCommunityTopContributorsrelayprovider: false,
        __relay_internal__pv__BarcelonaCanSeeSponsoredContentrelayprovider: false,
        __relay_internal__pv__BarcelonaShouldShowFediverseM075Featuresrelayprovider: false,
        __relay_internal__pv__BarcelonaIsInternalUserrelayprovider: false,
      }),
    });

    const resp = await fetch("https://www.threads.com/graphql/query", {
      method: "POST",
      redirect: "follow",
      headers: {
        "User-Agent": sessionResp.headers.get("User-Agent") ?? env?.EMBED_USER_AGENT ?? "",
        "X-ASBD-ID": "359341",
        "X-CSRFToken": csrfToken ?? "",
        "X-FB-LSD": lsd,
        "X-IG-App-ID": "238260118697367",
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });

    if (!resp.ok) {
      throw { code: resp.status, message: resp.statusText };
    }

    // SAFETY: Threads payload is checked against live image, video, and carousel samples.
    const { data, status } = (await resp.json()) as ThreadsResponse;

    if (status !== "ok") {
      throw { code: 500, message: "Threads API errored" };
    }

    const posts = data?.data?.edges?.[0]?.node?.thread_items
      ?.map((item) => item.post)
      .filter((post) => post !== undefined);

    if (!posts) {
      throw {
        code: 500,
        message: "Threads API returned unexpected structure",
      };
    }

    return posts;
  },
  async transform(raws, options) {
    const depth = options?.depth ?? 0;
    const raw = raws.at(-1);
    if (!raw) throw new Error("Threads transform requires at least one post");
    const parent = raws.at(-2);
    return {
      platform: this.type,
      author: {
        name: raw.user.full_name,
        avatar: raw.user.profile_pic_url,
        handle: raw.user.username,
        url: `https://threads.net/@${raw.user.username}`,
      },
      media: parseMedia(raw),
      text: raw.caption.text,
      stats: {
        comments: raw.text_post_app_info.direct_reply_count,
        likes: raw.like_count,
        reposts: raw.text_post_app_info.reshare_count ?? undefined,
      },
      reply_to:
        options?.includeContext !== false && depth < 1 && parent
          ? await this.transform([parent], { depth: depth + 1 })
          : undefined,
      url: `https://threads.net/@${raw.user.username}/post/${raw.code}`,
      timestamp: raw.taken_at,
      community_note: raw.media_overlay_info?.buttons?.[0].text,
    };
  },
} as const;
