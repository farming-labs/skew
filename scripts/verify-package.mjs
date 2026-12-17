// Copy into a project that installed the packed tarball and run it there, to check what npm
// users get. Run from this repository, the import would resolve to the source instead.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { createProxy, createSkewRouter } from "@farming-labs/skew";

const route = createSkewRouter({
  current: () => "B",
  releases: new Map([
    ["A", () => new Response("A")],
    ["B", () => new Response("B")],
  ]),
});

const page = await route(
  new Request("https://app.example/", { headers: { "sec-fetch-dest": "document" } }),
);
assert.equal(await page.text(), "B");
assert.equal(page.headers.get("set-cookie"), "__dpl=B; Path=/; SameSite=Lax; HttpOnly; Secure");

const pinned = await route(
  new Request("https://app.example/assets/a.js", { headers: { cookie: "__dpl=A" } }),
);
assert.equal(await pinned.text(), "A");

const release = http.createServer((_request, response) =>
  response.writeHead(303, { location: "/account" }).end(),
);
await new Promise((resolve) => release.listen(0, "127.0.0.1", resolve));
const proxy = createProxy(`http://127.0.0.1:${release.address().port}`);
const redirect = await proxy(
  new Request("https://app.example/login", { method: "POST", body: "a" }),
);
assert.equal(redirect.status, 303);
assert.equal(redirect.headers.get("location"), "/account");
release.close();

const entry = fileURLToPath(import.meta.resolve("@farming-labs/skew"));
assert.ok(fs.existsSync(entry.replace(/\.js$/, ".d.ts")), "the tarball ships its types");
console.log("The packed package routes requests, proxies to a release, and ships its types.");

const { createSkewClient } = await import("@farming-labs/skew/client");
assert.equal(typeof createSkewClient({ releaseId: "A" }).fetch, "function");
assert.ok(
  fs.existsSync(
    fileURLToPath(import.meta.resolve("@farming-labs/skew/client")).replace(/\.js$/, ".d.ts"),
  ),
);
