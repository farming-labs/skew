// Two releases behind the router, driven by a real browser. Each release is built the way a
// bundler emits one: a page, an entry script, and a lazy chunk whose names carry the release.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createProxy, createSkewRouter } from "@farming-labs/skew";
import { chromium } from "playwright";
import { serve } from "srvx";

function createRelease(id) {
  const page = `<!doctype html>
<title>${id}</title>
<h1>${id}</h1>
<button id="lazy">lazy</button>
<button id="lazy-query">lazy with ?dpl=</button>
<form method="post" action="/form"><button id="submit">submit</button></form>
<form method="post" action="/login"><button id="login">log in</button></form>
<output></output>
<script type="module" src="/assets/entry-${id}.js"></script>`;
  const entry = `const output = document.querySelector("output");
const load = (url) =>
  import(url).then(
    (chunk) => (output.textContent = chunk.release),
    () => (output.textContent = "failed"),
  );
document.querySelector("#lazy").onclick = () => load("/assets/lazy-${id}.js");
document.querySelector("#lazy-query").onclick = () => load("/assets/lazy-${id}.js?dpl=${id}");`;
  const files = new Map([
    ["/", ["text/html", page]],
    [`/assets/entry-${id}.js`, ["text/javascript", entry]],
    [`/assets/lazy-${id}.js`, ["text/javascript", `export const release = "${id}";`]],
    ["/api/release", ["application/json", JSON.stringify({ release: id })]],
  ]);
  return (request) => {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === "/form") {
      return new Response(`<h1>posted to ${id}</h1>`, { headers: { "content-type": "text/html" } });
    }
    if (request.method === "POST" && pathname === "/login") {
      return new Response(null, {
        status: 303,
        headers: { location: "/account", "set-cookie": `session=${id}; Path=/; HttpOnly` },
      });
    }
    if (pathname === "/account") {
      const session = /(?:^|; )session=([^;]*)/.exec(request.headers.get("cookie") ?? "")?.[1];
      return new Response(`<h1>${id} account, session ${session}</h1>`, {
        headers: { "content-type": "text/html" },
      });
    }
    const file = files.get(pathname);
    if (!file) return new Response("Not found", { status: 404 });
    return new Response(file[1], { headers: { "content-type": file[0] } });
  };
}

let browser;
let server;
let origin;
let handle;
/** The same releases, each served by its own HTTP server. */
const releaseServers = new Map();

before(async () => {
  browser = await chromium.launch();
  for (const id of ["A", "B"]) {
    const release = serve({
      port: 0,
      hostname: "127.0.0.1",
      silent: true,
      fetch: createRelease(id),
    });
    await release.ready();
    releaseServers.set(id, release);
  }
  server = serve({
    port: 0,
    hostname: "127.0.0.1",
    silent: true,
    fetch: (request) => handle(request),
  });
  await server.ready();
  origin = new URL(server.url).origin;
});

after(async () => {
  await browser?.close();
  await server?.close(true);
  for (const release of releaseServers.values()) await release.close(true);
});

/** Release A is live, and a tab has it open. */
async function openReleaseA(t, { router = true, proxy = false } = {}) {
  const release = (id) =>
    proxy ? createProxy(new URL(releaseServers.get(id).url).origin) : createRelease(id);
  const releases = new Map([
    ["A", release("A")],
    ["B", release("B")],
  ]);
  const state = { current: "A" };
  handle = router
    ? createSkewRouter({ current: () => state.current, releases })
    : (request) => releases.get(state.current)(request);
  const context = await browser.newContext();
  t.after(() => context.close());
  const open = async () => {
    const page = await context.newPage();
    await page.goto(origin + "/");
    return page;
  };
  const oldTab = await open();
  assert.equal(await oldTab.textContent("h1"), "A");
  return { releases, state, open, oldTab };
}

/** Click a button that loads the lazy chunk, and return the release it came from. */
async function loadChunk(page, button) {
  await page.evaluate(() => (document.querySelector("output").textContent = ""));
  await page.click(button);
  await page.waitForFunction(() => document.querySelector("output").textContent !== "");
  return page.textContent("output");
}

function fetchRelease(page, headers = {}) {
  return page.evaluate(
    (headers) =>
      fetch("/api/release", { headers })
        .then((response) => response.json())
        .then((body) => body.release),
    headers,
  );
}

test("without the router, an open page fails to load its chunk after a deploy", async (t) => {
  const { state, oldTab } = await openReleaseA(t, { router: false });
  state.current = "B";

  assert.equal(await loadChunk(oldTab, "#lazy"), "failed");
  assert.equal(await fetchRelease(oldTab), "B");
});

test("an open page keeps its release's chunk and data after a deploy", async (t) => {
  const { state, open, oldTab } = await openReleaseA(t);
  state.current = "B";

  assert.equal(await loadChunk(oldTab, "#lazy"), "A");
  assert.equal(await fetchRelease(oldTab), "A");
  const newTab = await open();
  assert.equal(await newTab.textContent("h1"), "B");
});

test("a form posted without JavaScript goes to the page's release", async (t) => {
  const { state, oldTab } = await openReleaseA(t);
  state.current = "B";

  await oldTab.click("#submit");
  await oldTab.waitForURL(origin + "/form");
  assert.equal(await oldTab.textContent("h1"), "posted to A");
});

test("an open page of a retired release reaches the current one", async (t) => {
  const { releases, state, oldTab } = await openReleaseA(t);
  state.current = "B";
  releases.delete("A");

  assert.equal(await fetchRelease(oldTab), "B");
});

test("after another tab loads a newer release, only ?dpl= and the header keep the old one", async (t) => {
  const { state, open, oldTab } = await openReleaseA(t);
  state.current = "B";
  await open();

  assert.equal(await loadChunk(oldTab, "#lazy"), "failed");
  assert.equal(await fetchRelease(oldTab), "B");
  assert.equal(await loadChunk(oldTab, "#lazy-query"), "A");
  assert.equal(await fetchRelease(oldTab, { "x-deployment-id": "A" }), "A");
});

test("behind createProxy, a release's redirect and cookie reach the browser", async (t) => {
  const { state, oldTab } = await openReleaseA(t, { proxy: true });
  state.current = "B";

  assert.equal(await loadChunk(oldTab, "#lazy"), "A");
  await oldTab.click("#login");
  await oldTab.waitForURL(origin + "/account");
  // A answered the post and set the cookie. The redirect loads a new page, which gets `current`.
  assert.equal(await oldTab.textContent("h1"), "B account, session A");
});
