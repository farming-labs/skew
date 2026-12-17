// Copy into a project that installed the packed tarball and run it there, to check what npm
// users get. Run from this repository, the import would resolve to the source instead.
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createSkewRouter } from "@farming-labs/skew";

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

const entry = fileURLToPath(import.meta.resolve("@farming-labs/skew"));
assert.ok(fs.existsSync(entry.replace(/\.js$/, ".d.ts")), "the tarball ships its types");
console.log("The packed package routes requests and ships its types.");
