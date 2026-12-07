import type { InstagramMedia } from "@embedly/platforms";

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

    const proxied = media
      ? Response.json(media)
      : new Response(null, { status: media === null ? 404 : 502 });
    if (request.cf?.colo) proxied.headers.set("X-Embedly-Colo", request.cf.colo);
    return proxied;
  },
} satisfies ExportedHandler;
