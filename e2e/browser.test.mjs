// Two releases behind the router, driven by a real browser. Each release is built the way a
// bundler emits one: a page, an entry script, and a lazy chunk whose names carry the release.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createProxy, createSkewRouter } from "@farming-labs/skew";
import { chromium } from "playwright";
import { serve } from "srvx";

const clientEntry = import.meta.resolve("@farming-labs/skew/client");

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
    ["/client.js", ["text/javascript", readFileSync(new URL(clientEntry), "utf8")]],
    ["/pin.js", ["text/javascript", readFileSync(new URL("./pin.js", clientEntry), "utf8")]],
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
    if (pathname === "/cached")
      return new Response(id, { headers: { "Cache-Control": "public, max-age=3600" } });
    if (pathname === "/redirect") return Response.redirect(releaseServers.get("B").url);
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
async function openReleaseA(t, { router = true, proxy = false, options = {} } = {}) {
  const release = (id) =>
    proxy ? createProxy(new URL(releaseServers.get(id).url).origin) : createRelease(id);
  const releases = new Map([
    ["A", release("A")],
    ["B", release("B")],
  ]);
  const state = { current: "A" };
  handle = router
    ? createSkewRouter({ current: () => state.current, releases, ...options })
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

test("the client keeps reads, chunks and form actions on A when a second tab changes the cookie", async (t) => {
  const options = {
    header: "x-farm-deployment-id",
    query: "release",
    retirement: { mutations: "reject" },
  };
  const { state, open, oldTab } = await openReleaseA(t, { proxy: true, options });
  await oldTab.evaluate(async (options) => {
    const { createSkewClient } = await import("/client.js");
    window.client = createSkewClient({
      ...options,
      releaseId: document.querySelector("h1").textContent,
    });
  }, options);
  state.current = "B";
  const newTab = await open();
  assert.equal(await fetchRelease(newTab), "B");
  assert.equal(await fetchRelease(oldTab), "B");
  const result = await oldTab.evaluate(async () => {
    const client = window.client;
    const data = await client.fetch(
      new Request("/api/release", { headers: { "x-farm-deployment-id": "B" } }),
    );
    const chunk = await import(client.url("/assets/lazy-A.js?x=1&x=2#keep"));
    const post = await client.fetch("/form", { method: "POST", body: "draft" });
    return [
      (await data.json()).release,
      chunk.release,
      await post.text(),
      client.url("/form?release=B&x=1&x=2#keep"),
    ];
  });
  assert.deepEqual(result, [
    "A",
    "A",
    "<h1>posted to A</h1>",
    origin + "/form?release=A&x=1&x=2#keep",
  ]);
  await oldTab.evaluate(() => {
    document.querySelector("form").action = window.client.url("/form");
  });
  await oldTab.click("#submit");
  assert.equal(await oldTab.textContent("h1"), "posted to A");
});

test("an old client sees a conflict after retirement without changing the new tab", async (t) => {
  const { state, open, oldTab, releases } = await openReleaseA(t, {
    proxy: true,
    options: { retirement: { mutations: "reject" } },
  });
  await oldTab.evaluate(async () => {
    const { createSkewClient } = await import("/client.js");
    window.client = createSkewClient({ releaseId: "A" });
  });
  state.current = "B";
  const newTab = await open();
  releases.delete("A");
  assert.equal(
    await oldTab.evaluate(
      async () => (await window.client.fetch("/form", { method: "POST" })).status,
    ),
    409,
  );
  assert.equal(await fetchRelease(newTab), "B");
});

test("a cached URL keeps separate variants for a header and a shared cookie", async (t) => {
  const { oldTab, state, open } = await openReleaseA(t);
  const read = (page, id) =>
    page.evaluate(
      async (id) =>
        (await fetch("/cached", { headers: id ? { "x-deployment-id": id } : {} })).text(),
      id,
    );
  assert.equal(await read(oldTab), "A");
  state.current = "B";
  await open();
  assert.equal(await read(oldTab), "B");
  assert.equal(await read(oldTab, "A"), "A");
  assert.equal(await read(oldTab, "B"), "B");
});

test("the client rejects other origins and cross-origin redirects", async (t) => {
  const { oldTab } = await openReleaseA(t);
  const checks = await oldTab.evaluate(async (other) => {
    const { createSkewClient } = await import("/client.js");
    const client = createSkewClient({ releaseId: "A" });
    return Promise.all(
      [() => client.url(other), () => client.fetch(other), () => client.fetch("/redirect")].map(
        async (action) => {
          try {
            await action();
            return false;
          } catch (error) {
            return error instanceof TypeError;
          }
        },
      ),
    );
  }, releaseServers.get("B").url);
  assert.deepEqual(checks, [true, true, true]);
});
