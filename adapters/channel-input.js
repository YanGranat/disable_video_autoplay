/* global YTAPSettings */
/* exported YTAPChannelInput */
const YTAPChannelInput = (() => {
  const MAX_RESPONSE_BYTES = 5_000_000;

  async function readChannelHtml(response) {
    const length = response.headers.get("content-length");
    if (length !== null && /^\d+$/.test(length) && Number(length) > MAX_RESPONSE_BYTES) {
      response.body?.cancel().catch(() => {});
      throw new Error("channel-response-too-large");
    }
    if (!response.body) throw new Error("channel-unavailable");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parts = [];
    let bytes = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) {
          reader.cancel().catch(() => {});
          throw new Error("channel-response-too-large");
        }
        parts.push(decoder.decode(value, { stream: true }));
      }
      parts.push(decoder.decode());
      return parts.join("");
    } finally {
      reader.releaseLock();
    }
  }

  function fromHtml(html) {
    // Read data as text; do not create a document that could load subresources.
    for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
      const match = script[1].match(/^(?:var\s+)?ytInitialData\s*=\s*(\{[\s\S]*\});?\s*$/);
      if (!match) continue;
      try {
        const data = JSON.parse(match[1]);
        const vanity = YTAPSettings.normalizeChannel(data.metadata?.channelMetadataRenderer?.vanityChannelUrl);
        if (vanity.startsWith("/@")) return vanity;
      } catch { /* A canonical link remains sufficient for a channel ID. */ }
    }
    for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
      if (!/\brel\s*=\s*(["'])canonical\1/i.test(tag[0])) continue;
      const href = tag[0].match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2];
      const key = YTAPSettings.normalizeChannel(href);
      if (/^\/(?:@|channel\/)/.test(key)) return key;
    }
    return "";
  }

  async function resolve(value) {
    const key = YTAPSettings.normalizeChannel(value);
    if (!/^\/(?:c|user)\//.test(key)) return key;
    // Resolve only an explicitly submitted channel URL, without browser cookies.
    const response = await fetch(`https://www.youtube.com${key}`, {
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "follow",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok || !YTAPSettings.normalizeChannel(response.url)) throw new Error("channel-unavailable");
    const html = await readChannelHtml(response);
    const result = fromHtml(html);
    if (!result) throw new Error("channel-unavailable");
    return result;
  }
  return Object.freeze({ resolve, fromHtml });
})();
