import assert from "node:assert/strict";
import test from "node:test";
import { createSkewRouter } from "@farming-labs/skew";

const origin = "https://app.example";

/** Releases that answer with their own ID and record the requests they get. */
function createReleases(ids) {
  const calls = [];
  const releases = new Map(
    ids.map((id) => [
      id,
      async (request) => {
        calls.push({ id, method: request.method, body: await request.text() });
        return new Response(id, {
          status: 201,
          headers: { "Set-Cookie": "session=1; Path=/", "Cache-Control": "private" },
        });
      },
    ]),
  );
  return { releases, calls };
}

const page = { "Sec-Fetch-Dest": "document" };

test("a page load gets the current release and a cookie naming it", async () => {
  const { releases } = createReleases(["A"]);
  const route = createSkewRouter({ current: () => "A", releases });

  const response = await route(new Request(origin + "/", { headers: page }));
  assert.equal(await response.text(), "A");
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "private");
  assert.deepEqual(response.headers.getSetCookie(), [
    "session=1; Path=/",
    "__dpl=A; Path=/; SameSite=Lax; HttpOnly; Secure",
  ]);

  const local = await route(new Request("http://localhost:3000/", { headers: page }));
  assert.equal(local.headers.getSetCookie()[1], "__dpl=A; Path=/; SameSite=Lax; HttpOnly");
});

test("an open page stays on its release after a deploy, and a new page load gets the new one", async () => {
  const { releases, calls } = createReleases(["A", "B"]);
  let current = "A";
  const route = createSkewRouter({ current: () => current, releases });
  const cookie = (await route(new Request(origin + "/", { headers: page }))).headers
    .getSetCookie()[1]
    .split(";")[0];

  current = "B";
  const fromOldPage = (path, init = {}) =>
    route(new Request(origin + path, { ...init, headers: { cookie, ...init.headers } }));
  assert.equal(await (await fromOldPage("/assets/lazy-h1a2b3c4d.js")).text(), "A");
  assert.equal(await (await fromOldPage("/api/save", { method: "POST", body: "x" })).text(), "A");
  assert.equal(await (await fromOldPage("/", { headers: page })).text(), "B");
  assert.deepEqual(
    calls.filter((call) => call.method === "POST"),
    [{ id: "A", method: "POST", body: "x" }],
  );
});

test("a header beats the query parameter, which beats the cookie", async () => {
  const { releases } = createReleases(["A", "B", "C"]);
  const route = createSkewRouter({ current: () => "C", releases });
  const send = async (path, headers) =>
    (await route(new Request(origin + path, { headers }))).text();

  assert.equal(await send("/x?dpl=B", { "x-deployment-id": "A", cookie: "__dpl=C" }), "A");
  assert.equal(await send("/x?dpl=B", { cookie: "__dpl=A" }), "B");
  assert.equal(await send("/x", { cookie: "other=1; __dpl=A" }), "A");
});

test("an unknown or retired release falls back to the current one", async () => {
  const { releases, calls } = createReleases(["A", "B"]);
  const route = createSkewRouter({ current: () => "B", releases });
  const send = async (headers, init = {}) =>
    (await route(new Request(origin + "/api", { ...init, headers }))).text();

  assert.equal(await send({ "x-deployment-id": "Z" }), "B");
  assert.equal(await send({ "x-deployment-id": "__proto__" }), "B");
  assert.equal(await send({ "x-deployment-id": "" }), "B");
  releases.delete("A");
  assert.equal(await send({ cookie: "__dpl=A" }, { method: "POST", body: "y" }), "B");
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
});

test("a form posted without JavaScript goes to the page's release", async () => {
  const { releases } = createReleases(["A", "B"]);
  const route = createSkewRouter({ current: () => "B", releases });
  const response = await route(
    new Request(origin + "/login", {
      method: "POST",
      body: "name=a",
      headers: { ...page, cookie: "__dpl=A" },
    }),
  );
  assert.equal(await response.text(), "A");
  assert.deepEqual(response.headers.getSetCookie(), ["session=1; Path=/"]);
});

test("names are configurable", async () => {
  const { releases } = createReleases(["A", "B"]);
  const route = createSkewRouter({
    current: () => "B",
    releases,
    header: "x-farm-deployment-id",
    query: "v",
    cookie: "release",
  });
  const send = async (path, headers = {}) => route(new Request(origin + path, { headers }));

  assert.equal(await (await send("/", { "x-farm-deployment-id": "A" })).text(), "A");
  assert.equal(await (await send("/?v=A")).text(), "A");
  assert.equal(await (await send("/", { cookie: "release=A" })).text(), "A");
  assert.match((await send("/", page)).headers.getSetCookie()[1], /^release=B;/);
});

test("rejects a router it cannot run, with the fix", async () => {
  const { releases } = createReleases(["A"]);
  assert.throws(() => createSkewRouter({ current: "A", releases }), /`current` as a function/);
  assert.throws(
    () => createSkewRouter({ current: () => "A", releases: {} }),
    /`releases` as a Map/,
  );
  assert.throws(
    () => createSkewRouter({ current: () => "A", releases, cookie: "a b" }),
    /valid cookie name/,
  );

  const unregistered = createSkewRouter({ current: () => "B", releases });
  await assert.rejects(unregistered(new Request(origin)), /"B" is not in `releases`/);
  const invalid = createSkewRouter({ current: () => "A;B", releases });
  await assert.rejects(invalid(new Request(origin)), /for a release ID, not "A;B"/);
});

test("rejects retired writes before dispatch, with the same pin precedence as reads", async () => {
  const { releases, calls } = createReleases(["A", "B"]);
  const route = createSkewRouter({
    current: () => "B",
    releases,
    retirement: { mutations: "reject" },
  });
  releases.delete("A");
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
    for (const [query, headers] of [
      ["?dpl=B", { "x-deployment-id": "A", cookie: "__dpl=B" }],
      ["?dpl=A", { cookie: "__dpl=B" }],
      ["", { cookie: "__dpl=A" }],
    ]) {
      const request = new Request(origin + "/save" + query, { method, headers, body: "draft" });
      const response = await route(request);
      assert.equal(response.status, 409);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(request.bodyUsed, false);
    }
  }
  assert.deepEqual(calls, []);
  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    await route(new Request(origin + "?dpl=A", { method }));
  }
  await route(new Request(origin, { method: "POST" }));
  await route(new Request(origin + "?dpl=B", { method: "POST", headers: { cookie: "__dpl=A" } }));
  assert.deepEqual(
    calls.map(({ id }) => id),
    ["B", "B", "B", "B", "B"],
  );
  assert.throws(
    () => createSkewRouter({ current: () => "B", releases, retirement: { mutations: "ignore" } }),
    /retirement.mutations/,
  );
});

test("varies cached reads by the routing inputs and keeps document cookies private", async () => {
  for (const vary of ["Accept, COOKIE", "*"]) {
    const response = new Response("stream", {
      headers: { vary, "Cache-Control": "public, max-age=60" },
    });
    const route = createSkewRouter({
      current: () => "A",
      releases: new Map([["A", () => response]]),
      header: "X-Farm-Deployment-ID",
    });
    for (const headers of [
      { "x-farm-deployment-id": "A" },
      page,
      {},
      { "x-farm-deployment-id": "retired" },
    ]) {
      const result = await route(new Request(origin, { headers }));
      assert.equal(result.body, response.body);
      assert.equal(
        result.headers.get("vary").toLowerCase(),
        vary === "*" ? "*" : "accept, cookie, x-farm-deployment-id, sec-fetch-dest",
      );
      assert.equal(
        result.headers.get("cache-control"),
        headers["x-farm-deployment-id"] === "A" ? "public, max-age=60" : "private, no-store",
      );
    }
    assert.equal(response.headers.get("vary"), vary);
    assert.equal(response.headers.has("set-cookie"), false);
  }
});

test("validates client and router settings before sending a request", async () => {
  const { createSkewClient } = await import("@farming-labs/skew/client");
  const { releases } = createReleases(["A"]);
  for (const invalid of [{ header: "bad name" }, { query: " " }]) {
    assert.throws(() => createSkewClient({ releaseId: "A", ...invalid }), TypeError);
    assert.throws(() => createSkewRouter({ current: () => "A", releases, ...invalid }), TypeError);
  }
  for (const releaseId of ["", null, "a/b", "z".repeat(201)]) {
    assert.throws(() => createSkewClient({ releaseId }), /releaseId/);
  }
});
