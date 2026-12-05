const assert = require("node:assert/strict");
const vm = require("node:vm");
const { test } = require("node:test");
const { runScripts } = require("./load_scripts.cjs");

function harness(responseFactory) {
  const requests = [];
  let ok = true;
  let vanity = "https://www.youtube.com/@example";
  let canonical = "https://www.youtube.com/channel/UCEXAMPLE";
  const html = () => `<script>var ytInitialData = ${JSON.stringify({ metadata: { channelMetadataRenderer: { vanityChannelUrl: vanity } } })};</script><link rel="canonical" href="${canonical}"><img src="https://assets.example/image.png">`;
  const context = vm.createContext({ URL, AbortSignal, TextDecoder,
    fetch: async (url, options) => {
      requests.push({ url, options });
      const response = responseFactory ? responseFactory() : new Response(html());
      return { ok, url, headers: response.headers, body: response.body, text: () => response.text() };
    },
  });
  runScripts(context, ["vendor/domain-parser.js", "core/site-context.js", "core/settings.js", "adapters/channel-input.js"]);
  const adapter = vm.runInContext("YTAPChannelInput", context);
  return { adapter, requests, fail() { ok = false; }, canonicalOnly() { vanity = ""; }, invalid() { vanity = ""; canonical = "https://foreign.example/@unrelated"; } };
}

test("modern channel input is local; legacy resolution uses only public cookie-free requests", async () => {
  const h = harness();
  assert.equal(await h.adapter.resolve("@example"), "/@example");
  assert.equal(await h.adapter.resolve("https://foreign.example/c/example"), "");
  assert.equal(h.requests.length, 0);
  assert.equal(await h.adapter.resolve("youtube.com/c/Example"), "/@example");
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, "https://www.youtube.com/c/example");
  assert.equal(h.requests[0].options.credentials, "omit");
  assert.equal(h.requests[0].options.referrerPolicy, "no-referrer");
  h.canonicalOnly();
  assert.equal(await h.adapter.resolve("youtube.com/user/Example"), "/channel/ucexample");
});

test("unavailable or unrelated channel metadata does not create an exception", async () => {
  const h = harness();
  h.fail();
  await assert.rejects(h.adapter.resolve("youtube.com/c/example"), /channel-unavailable/);
  const invalid = harness();
  invalid.invalid();
  await assert.rejects(invalid.adapter.resolve("youtube.com/c/example"), /channel-unavailable/);
});

test("a consent redirect is not accepted as a channel and does not require cookies", async () => {
  const requests = [];
  const context = vm.createContext({ URL, AbortSignal,
    fetch: async (_url, options) => { requests.push(options); return {
      ok: true, url: "https://consent.example/", text: async () => "<title>Consent</title>",
    }; },
  });
  runScripts(context, ["core/site-context.js", "core/settings.js", "adapters/channel-input.js"]);
  const adapter = vm.runInContext("YTAPChannelInput", context);
  await assert.rejects(adapter.resolve("youtube.com/c/example"), /channel-unavailable/);
  assert.equal(requests[0].credentials, "omit");
  assert.equal(await adapter.resolve("@example"), "/@example");
  assert.equal(requests.length, 1, "direct handles must remain usable without a network lookup");
});

test("an oversized declared response is cancelled before reading its body", async () => {
  let reads = 0;
  let cancelled = false;
  const h = harness(() => ({
    headers: new Headers({ "Content-Length": "5000001" }),
    body: { getReader() { reads++; throw new Error("unexpected read"); }, async cancel() { cancelled = true; } },
    async text() { reads++; return ""; },
  }));
  await assert.rejects(h.adapter.resolve("youtube.com/c/example"), /channel-response-too-large/);
  assert.equal(reads, 0);
  assert.equal(cancelled, true);
});

test("the decoded response is bounded by bytes even without a truthful content length", async () => {
  for (const headers of [{}, { "Content-Length": "20" }]) {
    let cancelled = false;
    let pulled = 0;
    const chunk = new TextEncoder().encode("é".repeat(300000));
    const body = new ReadableStream({
      pull(controller) {
        pulled++;
        if (pulled > 20) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const h = harness(() => new Response(body, { headers }));
    await assert.rejects(h.adapter.resolve("youtube.com/c/example"), /channel-response-too-large/);
    assert.equal(pulled, 9, "stop after the first chunk crossing the byte limit");
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
  }
});

test("legacy lookup decodes UTF-8 split across response chunks", async () => {
  const html = '<link rel="canonical" href="https://www.youtube.com/@café">';
  const bytes = new TextEncoder().encode(html);
  const split = bytes.indexOf(0xc3) + 1;
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(bytes.slice(0, split));
    controller.enqueue(bytes.slice(split));
    controller.close();
  } });
  const h = harness(() => new Response(body));
  assert.equal(await h.adapter.resolve("youtube.com/c/example"), "/@caf%c3%a9");
  assert.equal(body.locked, false);
});
