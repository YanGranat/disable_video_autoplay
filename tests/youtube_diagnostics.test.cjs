const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHarness, FakeCustomEvent, trustedPlayerPointer, trustedPlayerClick, copiedConsoleText } = require("./helpers/playback.cjs");

function playerFor(h) {
  let ad = false;
  const player = { classList: { contains: () => ad }, getVideoData: () => ({ video_id: "one" }) };
  h.video.closest = selector => selector === "#movie_player" ? player : null;
  return { setAd: value => { ad = value; } };
}

test("copied input timing includes trusted pointer and delegated click processing before Play", async () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
  playerFor(h);
  await assert.rejects(h.video.play(), { name: "NotAllowedError" });
  h.advanceTime(10);
  const pointer = trustedPlayerPointer(h.video);
  let timestampReads = 0;
  Object.defineProperty(pointer, "timeStamp", { get() { timestampReads++; return 1; } });
  h.windowTarget.dispatchEvent(pointer);
  h.windowTarget.dispatchEvent(trustedPlayerClick(h.video));
  await h.video.play();
  const text = copiedConsoleText(h.consoleEntries);
  assert.match(text, /gesture kind=pointerdown .*atMs=\d+.*eventAtMs=1.*inputQueueMs=\d+.*inputHandlingMs=\d+/);
  assert.match(text, /delegated click .*atMs=\d+.*eventAtMs=unknown.*inputQueueMs=unknown/);
  assert.equal(h.video.playCalls, 1);
  assert.equal(h.video.pauseCalls, 0);
  assert.equal(timestampReads, 1);
});

test("a trusted resume after a long pause opens fresh bounded diagnostics without renewing playback permission", async () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
  playerFor(h);
  await assert.rejects(h.video.play(), { name: "NotAllowedError" });
  h.advanceTime(10);
  h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
  await h.video.play();
  h.video.pause();
  h.advanceTime(6000);
  h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
  h.windowTarget.dispatchEvent(trustedPlayerClick(h.video));
  await h.video.play();
  assert.equal(h.video.playCalls, 2);
  assert.equal(h.video.pauseCalls, 1);
  const text = copiedConsoleText(h.consoleEntries);
  assert.equal((text.match(/YouTube media observation hooks=/g) || []).length, 2);
  assert.match(text, /manual play result.*reason=authorized-controller-play.*nativeAtMs=\d+.*requestToNativeMs=\d+/);
  for (let i = 0; i < 12; i++) await h.video.play();
  assert.equal((copiedConsoleText(h.consoleEntries).match(/YouTube media observation hooks=/g) || []).length, 2);
});

test("Debug off never reads input timestamps or frame APIs, and unrelated input never opens a resume window", async () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: false });
  playerFor(h);
  let reads = 0;
  Object.defineProperty(h.video, "requestVideoFrameCallback", { get() { reads++; throw new Error("private-frame-getter"); } });
  const pointer = trustedPlayerPointer(h.video);
  Object.defineProperty(pointer, "timeStamp", { get() { reads++; throw new Error("private-input-getter"); } });
  await assert.rejects(h.video.play(), { name: "NotAllowedError" });
  h.advanceTime(10);
  h.windowTarget.dispatchEvent(pointer);
  await h.video.play();
  assert.equal(reads, 0);
  assert.equal(h.consoleEntries.length, 0);
  h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-config", { detail: { debug: true } }));
  h.video.pause();
  h.advanceTime(6000);
  h.windowTarget.dispatchEvent({ ...trustedPlayerPointer(h.video), target: h.document.body, composedPath: () => [h.document.body] });
  await h.video.play();
  assert.doesNotMatch(copiedConsoleText(h.consoleEntries), /YouTube media observation hooks=/);
  assert.equal(h.video.playCalls, 2);
  assert.equal(reads, 0);
});

test("a delayed controller resume is observed without extending the playback gesture window", async () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
  playerFor(h);
  await assert.rejects(h.video.play(), { name: "NotAllowedError" });
  h.advanceTime(10);
  h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
  await h.video.play();
  h.video.pause();
  h.advanceTime(6000);
  h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
  h.windowTarget.dispatchEvent(trustedPlayerClick(h.video));
  h.advanceTime(2500);
  await h.video.play();
  assert.equal((copiedConsoleText(h.consoleEntries).match(/YouTube media observation hooks=/g) || []).length, 2);
  assert.equal(h.video.playCalls, 2);
  assert.equal(h.video.pauseCalls, 1);
});

test("copied YouTube source events retain ad, content and resource-selection evidence", () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
  const player = playerFor(h);
  h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-start"));
  assert.match(copiedConsoleText(h.consoleEntries), /Tracing main video events/);
  player.setAd(true);
  h.video.duration = 20;
  h.video.src = "blob:private-first-source";
  h.video.currentSrc = h.video.src;
  h.video.dispatchEvent({ type: "playing" });
  player.setAd(false);
  h.video.duration = 300;
  h.video.src = "blob:private-second-source";
  h.video.dispatchEvent({ type: "emptied" });
  h.video.currentSrc = h.video.src;
  h.video.dispatchEvent({ type: "playing" });
  const text = copiedConsoleText(h.consoleEntries);
  assert.match(text, /VIDEO: playing .*duration=20\.00.*adShowing=true.*controllerContent=unknown.*assignedMatchesCurrent=true/);
  assert.match(text, /VIDEO: emptied .*duration=300\.00.*adShowing=false.*controllerContent=current.*assignedMatchesCurrent=false/);
  assert.match(text, /VIDEO: playing .*duration=300\.00.*adShowing=false.*controllerContent=current.*assignedMatchesCurrent=true/);
  assert.match(text, /VIDEO: playing .*atMs=\d+/);
  assert.doesNotMatch(text, /private-first-source|private-second-source|watch\?v=/);
});

test("authorized native outcomes are bounded observations, not playback retries", async () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
  playerFor(h);
  await assert.rejects(h.video.play(), { name: "NotAllowedError" });
  assert.equal(h.video.playCalls, 0);
  h.advanceTime(10);
  h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
  h.windowTarget.dispatchEvent(trustedPlayerClick(h.video));
  await assert.doesNotReject(h.video.play());
  h.video.pause();
  const source = h.video.currentSrc;
  for (let i = 0; i < 12; i++) await assert.doesNotReject(h.video.play());
  const text = copiedConsoleText(h.consoleEntries);
  assert.equal((text.match(/reason=authorized-controller-play/g) || []).length, 8);
  assert.equal(h.video.playCalls, 13);
  assert.equal(h.video.pauseCalls, 1);
  assert.equal(h.video.currentSrc, source);
  assert.equal(h.video.paused, false);
  assert.match(text, /YouTube manual play result.*playSeq=3/);
});

test("unmeasured ad state stays unknown without logging page-provided values", () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
  const player = playerFor(h);
  player.setAd("untrusted-ad-value");
  h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-start"));
  assert.match(copiedConsoleText(h.consoleEntries), /Tracing main video events/);
  h.video.dispatchEvent({ type: "playing" });
  const text = copiedConsoleText(h.consoleEntries);
  assert.match(text, /VIDEO: playing .*adShowing=unknown/);
  assert.doesNotMatch(text, /untrusted-ad-value/);
});

test("native outcome observation expires and does not survive Debug or route resets", async () => {
  for (const cancel of ["expired", "debug-off", "route-return"]) {
    const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
    playerFor(h);
    await assert.rejects(h.video.play(), { name: "NotAllowedError" });
    h.advanceTime(10);
    h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
    await assert.doesNotReject(h.video.play());
    if (cancel === "expired") h.advanceTime(5001);
    else if (cancel === "debug-off") for (const debug of [false, true]) h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-config", { detail: { debug } }));
    else {
      for (const id of ["two", "one"]) {
        h.location.search = "?v=" + id;
        h.location.href = "https://www.youtube.com/watch?v=" + id;
        h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-start"));
      }
      h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-disarm"));
    }
    await assert.doesNotReject(h.video.play());
    assert.doesNotMatch(copiedConsoleText(h.consoleEntries), /reason=authorized-controller-play/);
    assert.equal(h.video.playCalls, 2);
  }
});

test("YouTube playback remains passive with diagnostic logging off", async () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: false });
  playerFor(h);
  await assert.rejects(h.video.play(), { name: "NotAllowedError" });
  h.advanceTime(10);
  h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
  await assert.doesNotReject(h.video.play());
  await assert.doesNotReject(h.video.play());
  assert.equal(h.video.playCalls, 2);
  assert.equal(h.video.pauseCalls, 0);
  assert.equal(h.consoleEntries.length, 0);
});

test("turning Debug off stops media snapshots on previously traced videos", () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
  playerFor(h);
  h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-start"));
  assert.match(copiedConsoleText(h.consoleEntries), /Tracing main video events/);
  h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-config", { detail: { debug: false } }));
  let sourceReads = 0;
  const source = h.video.currentSrc;
  Object.defineProperty(h.video, "currentSrc", { get() { sourceReads++; return source; } });
  const count = h.consoleEntries.length;
  for (const type of ["waiting", "seeking", "seeked", "durationchange", "stalled"]) h.video.dispatchEvent({ type });
  assert.equal(sourceReads, 0);
  assert.equal(h.consoleEntries.length, count);
  assert.equal(h.video.playCalls, 0);
  assert.equal(h.video.pauseCalls, 0);
  h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-config", { detail: { debug: true } }));
  const before = sourceReads;
  h.video.dispatchEvent({ type: "waiting" });
  assert.ok(sourceReads > before);
  assert.match(copiedConsoleText(h.consoleEntries), /VIDEO: waiting/);
});

test("manual source-reset observation starts before native Play and cancels on Debug or route change", async () => {
  for (const cancel of ["debug-off", "route-return"]) {
    const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
    playerFor(h);
    await assert.rejects(h.video.play(), { name: "NotAllowedError" });
    h.advanceTime(10);
    const originalPause = Object.getPrototypeOf(Object.getPrototypeOf(h.video)).pause;
    h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
    const promise = h.video.play();
    h.video.currentSrc = "blob:independent-resource";
    await assert.doesNotReject(promise);
    h.video.pause();
    let text = copiedConsoleText(h.consoleEntries);
    assert.match(text, /YouTube media observation.*windowMs=5000.*limit=24/);
    assert.match(text, /YouTube media operation.*operation=pause.*mediaId=m\d/);
    assert.match(text, /manual play result.*sourceId=s1.*settledSourceId=s2/);
    const before = (text.match(/YouTube media operation /g) || []).length;
    if (cancel === "debug-off") {
      for (const debug of [false, true]) h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-config", { detail: { debug } }));
    } else {
      for (const id of ["two", "one"]) {
        h.location.search = "?v=" + id;
        h.location.href = "https://www.youtube.com/watch?v=" + id;
        h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-start"));
      }
    }
    h.video.pause();
    text = copiedConsoleText(h.consoleEntries);
    assert.equal((text.match(/YouTube media operation /g) || []).length, before);
    assert.equal(Object.getPrototypeOf(Object.getPrototypeOf(h.video)).pause, originalPause);
    assert.equal(h.video.playCalls, 1);
    assert.equal(h.video.pauseCalls, 2);
  }
});

test("late native settlements cannot be attributed to a cancelled diagnostic window", async () => {
  for (const cancel of ["expiry", "debug-off", "route-return"]) {
    const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true });
    playerFor(h);
    await assert.rejects(h.video.play(), { name: "NotAllowedError" });
    h.advanceTime(10);
    h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
    let resolve;
    h.video.nativePlayPromise = new Promise(done => { resolve = done; });
    const promise = h.video.play();
    assert.equal(promise, h.video.nativePlayPromise);
    if (cancel === "expiry") h.advanceTime(5000);
    else if (cancel === "debug-off") {
      for (const debug of [false, true]) h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-config", { detail: { debug } }));
    } else for (const id of ["two", "one"]) {
      h.location.search = "?v=" + id;
      h.location.href = "https://www.youtube.com/watch?v=" + id;
      h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-start"));
    }
    resolve();
    await assert.doesNotReject(promise);
    assert.doesNotMatch(copiedConsoleText(h.consoleEntries), /manual play result/);
    assert.equal(h.video.playCalls, 1);
  }
});

test("copied playback summaries separate page resets from extension playback actions", async () => {
  const h = createHarness({ hostname: "www.youtube.com", pathname: "/watch", search: "?v=one", debug: true, pauseOnHidden: true, resumeOnVisible: true });
  playerFor(h);
  h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-start"));
  await assert.rejects(h.video.play(), { name: "NotAllowedError" });
  assert.equal(h.video.playCalls, 0);
  h.advanceTime(10);
  h.windowTarget.dispatchEvent(trustedPlayerPointer(h.video));
  await h.video.play();
  h.video.dispatchEvent({ type: "play" });
  h.video.dispatchEvent({ type: "playing" });
  h.video.dispatchEvent({ type: "waiting" });
  h.video.dispatchEvent({ type: "playing" });
  assert.doesNotMatch(copiedConsoleText(h.consoleEntries), /playback summary.*media-restarted/);
  h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-finish"));
  h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-config", { detail: { debug: true } }));
  h.video.dispatchEvent({ type: "emptied" });
  h.video.currentSrc = "blob:private-replacement-source";
  await h.video.play();
  h.video.dispatchEvent({ type: "play" });
  h.video.dispatchEvent({ type: "playing" });
  let text = copiedConsoleText(h.consoleEntries);
  assert.match(text, /playback summary.*reason=media-restarted.*starts=2/);
  assert.match(text, /sourceResets=1.*sourceChanges=1.*playRequests=2.*blockedRequests=0.*extensionActions=0/);
  assert.match(text, /priorBlock=true.*pointerStart=1.*pointerEnd=1.*routeChanged=false.*tracingAvailable=true/);
  assert.match(text, /navigationAtStart=started.*navigationFinishes=1.*navigationFinishMs=\d+.*configUpdates=1/);
  assert.equal(h.video.playCalls, 2);
  assert.equal(h.video.pauseCalls, 0);
  h.document.hidden = true;
  h.document.dispatchEvent({ type: "visibilitychange" });
  assert.equal(h.video.paused, true);
  h.document.hidden = false;
  h.document.dispatchEvent({ type: "visibilitychange" });
  assert.equal(h.video.playCalls, 3, "visibility may restore playback it actually paused");
  h.video.pause();
  h.windowTarget.dispatchEvent(new FakeCustomEvent("ytap-resume"));
  assert.equal(h.video.playCalls, 3, "the channel command cannot override manual Pause");
  assert.equal(h.video.paused, true);
  h.location.search = "?v=two";
  h.location.href = "https://www.youtube.com/watch?v=two";
  h.windowTarget.dispatchEvent(new FakeCustomEvent("yt-navigate-start"));
  text = copiedConsoleText(h.consoleEntries);
  assert.match(text, /playback summary.*reason=route.*extensionActions=2.*actionKinds=visibility.*routeChanged=true/);
  assert.doesNotMatch(text, /private-replacement-source/);
});
