const assert = require("node:assert/strict");
const { renderDomainParser } = require("../scripts/build.cjs");
const vm = require("node:vm");
const { test } = require("node:test");
const { runScripts } = require("./load_scripts.cjs");
const context = vm.createContext({ URL });
runScripts(context, ["vendor/domain-parser.js", "core/site-context.js", "core/settings.js", "core/site-rules.js"]);
const settings = vm.runInContext("({ ...YTAPSettings, ...YTAPSiteRules })", context);

test("the generated domain parser initializes once on the first parse", () => {
  const sandbox = vm.createContext({ initializations: 0 });
  const source = renderDomainParser("initializations++; exports.parse = (host, options) => [host, options];",
    "Fixture license", "0.0.0");
  vm.runInContext(source, sandbox);
  assert.equal(sandbox.initializations, 0);
  const parser = vm.runInContext("YTAPDomainParser", sandbox);
  const options = { allowPrivateDomains: true };
  assert.deepEqual(Array.from(parser.parse("site.example", options)), ["site.example", options]);
  parser.parse("other.example", options);
  assert.equal(sandbox.initializations, 1);
});

test("site collections validate each input once and retain independent domain membership", () => {
  vm.runInContext(`
    let parserCalls = 0;
    const instrumentedParser = { parse(...args) { parserCalls += 1; return YTAPDomainParser.parse(...args); } };
  `, context);
  const counted = vm.createContext({ URL, YTAPDomainParser: vm.runInContext("instrumentedParser", context) });
  runScripts(counted, ["core/site-context.js", "core/site-rules.js"]);
  const rules = vm.runInContext("YTAPSiteRules", counted);
  const inputs = Array.from({ length: 200 }, (_, i) => `site${i}.example.com`);
  assert.equal(rules.normalizeSiteLibrary(inputs).length, 200);
  assert.equal(vm.runInContext("parserCalls", context), 200);
  assert.equal(rules.normalizeSiteLibrary([...inputs, "example.com", "notexample.com"]).length, inputs.length + 2);
  assert.deepEqual(Array.from(rules.normalizeSiteLibrary(["www.ck", "a.www.ck", "localhost", "a.localhost"])), ["a.localhost", "a.www.ck", "localhost", "www.ck"]);
});

test("site rules require a valid host below a public or private suffix", () => {
  for (const raw of ["garbage!!", "com", "co.uk", "github.io", "a..com", "-a.com", "a-.com", "https://user:pass@example.com", "a".repeat(64) + ".com"]) {
    assert.equal(settings.normalizeSite(raw), "", raw);
  }
  for (const host of ["example.com", "example.co.uk", "sample.github.io", "www.co.uk", "www.ck", "localhost", "127.0.0.1", "[::1]", "example.test"]) {
    assert.equal(settings.normalizeSite(host), host, host);
  }
  assert.equal(settings.normalizeSite("https://www.Example.com./path"), "example.com");
  assert.equal(settings.normalizeSite("https://例え.jp/path"), "xn--r8jz45g.jp");
  assert.deepEqual(Array.from(settings.normalizeSiteLibrary(["com", "example.com", "co.uk", "example.co.uk"])), ["example.co.uk", "example.com"]);
});

test("channel inputs have bounded decoded segments and support legacy URLs", () => {
  for (const raw of ["@" + "a".repeat(31), "@" + "a".repeat(5000), "/@good%2fbad", "/c/good%2fbad", "/channel/" + "a".repeat(65)]) {
    assert.equal(settings.normalizeChannel(raw), "", raw.slice(0, 80));
  }
  assert.equal(settings.normalizeChannel("youtube.com/c/Пример"), "/c/%d0%9f%d1%80%d0%b8%d0%bc%d0%b5%d1%80");
  assert.equal(settings.normalizeChannel("youtube.com/user/Example/videos"), "/user/example");
  assert.ok(settings.normalizeChannel("@" + "a".repeat(30)));
});

test("site exclusions override global and selected-site coverage without affecting siblings", () => {
  const cfg = { applyToOtherSites: true, siteLibrary: ["example.com"], siteExclusions: ["media.example.com"] };
  assert.equal(settings.otherSiteRule(cfg, "media.example.com").blocked, false);
  assert.equal(settings.otherSiteRule(cfg, "cdn.media.example.com").blocked, false);
  assert.equal(settings.otherSiteRule(cfg, "other.example.com").blocked, true);
  const off = settings.setSiteBlocking(cfg, "other.example.com", false);
  assert.equal(settings.otherSiteRule({ ...cfg, ...off }, "other.example.com").blocked, false);
  assert.equal(settings.otherSiteRule({ ...cfg, ...off }, "third.example.com").blocked, true);
  const on = settings.setSiteBlocking({ ...cfg, applyToOtherSites: false }, "media.example.com", true);
  assert.equal(settings.otherSiteRule({ ...cfg, applyToOtherSites: false, ...on }, "media.example.com").blocked, true);
  assert.equal(settings.setSiteBlocking(cfg, "youtube.com", true), null);
});
