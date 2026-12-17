import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import zlib from "node:zlib";
import { createProxy } from "@farming-labs/skew";
import { serve } from "srvx";

/** A real HTTP server standing in for a release. It records what it receives. */
let release;
let releaseOrigin;
let received;

before(async () => {
  release = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received = { method: req.method, url: req.url, headers: req.headers, body };
    const path = req.url.split("?")[0];
    if (path === "/login") {
      res.writeHead(303, [
        ["location", "/account"],
        ["set-cookie", "session=abc; Path=/; HttpOnly"],
        ["set-cookie", "theme=dark; Path=/"],
      ]);
      return res.end();
    }
    if (path === "/compressed") {
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
      return res.end(zlib.gzipSync("unzipped"));
    }
    if (path === "/hop") {
      res.writeHead(200, {
        connection: "x-internal",
        "x-internal": "1",
        "keep-alive": "timeout=5",
      });
      return res.end("hop");
    }
    res.writeHead(201, { "content-type": "text/plain", "x-release": "A" });
    res.end(`${req.method} ${req.url} ${body}`);
  });
  await new Promise((resolve) => release.listen(0, "127.0.0.1", resolve));
  releaseOrigin = `http://127.0.0.1:${release.address().port}`;
});

after(() => release.close());

const proxy = () => createProxy(releaseOrigin);

test("forwards the method, path, query, and body, and returns the release's response", async () => {
  const response = await proxy()(
    new Request("https://app.example/api/save?draft=1", { method: "POST", body: "name=a" }),
  );
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("x-release"), "A");
  assert.equal(await response.text(), "POST /api/save?draft=1 name=a");

  const head = await proxy()(new Request("https://app.example/", { method: "HEAD" }));
  assert.equal(head.status, 201);
  assert.equal(received.method, "HEAD");
});

test("passes a redirect and its cookies through instead of following it", async () => {
  const response = await proxy()(
    new Request("https://app.example/login", { method: "POST", body: "user=a" }),
  );
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/account");
  assert.deepEqual(response.headers.getSetCookie(), [
    "session=abc; Path=/; HttpOnly",
    "theme=dark; Path=/",
  ]);
  assert.equal(received.url, "/login");
});

test("tells the release the public host and scheme", async () => {
  await proxy()(new Request("https://app.example/", { headers: { host: "app.example" } }));
  assert.equal(received.headers.host, new URL(releaseOrigin).host);
  assert.equal(received.headers["x-forwarded-host"], "app.example");
  assert.equal(received.headers["x-forwarded-proto"], "https");
});

test("replaces forwarding headers a client sent", async () => {
  const request = new Request("https://app.example/", {
    headers: {
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "http",
      "x-forwarded-for": "1.2.3.4",
      "x-forwarded-port": "8443",
      "x-real-ip": "1.2.3.4",
      forwarded: "for=1.2.3.4;host=evil.example",
    },
  });
  await proxy()(request);
  assert.equal(received.headers["x-forwarded-host"], "app.example");
  assert.equal(received.headers["x-forwarded-proto"], "https");
  for (const name of ["x-forwarded-for", "x-forwarded-port", "x-real-ip", "forwarded"]) {
    assert.equal(received.headers[name], undefined, name);
  }

  Object.defineProperty(request, "ip", { value: "203.0.113.7" });
  await proxy()(request);
  assert.equal(received.headers["x-forwarded-for"], "203.0.113.7");
});

test("behind a load balancer, srvx's trustProxy passes the public request on", async () => {
  const router = serve({
    port: 0,
    hostname: "127.0.0.1",
    silent: true,
    trustProxy: "loopback",
    fetch: proxy(),
  });
  await router.ready();
  try {
    await fetch(router.url, {
      headers: {
        "x-forwarded-host": "shop.example",
        "x-forwarded-proto": "https",
        "x-forwarded-for": "198.51.100.9",
      },
    });
  } finally {
    await router.close(true);
  }
  assert.equal(received.headers["x-forwarded-host"], "shop.example");
  assert.equal(received.headers["x-forwarded-proto"], "https");
  assert.equal(received.headers["x-forwarded-for"], "198.51.100.9");
});

test("drops hop-by-hop headers both ways", async () => {
  const response = await proxy()(
    new Request("https://app.example/hop", {
      headers: {
        connection: "x-client-hop",
        "x-client-hop": "1",
        "proxy-authorization": "Basic Zm9vOmJhcg==",
        te: "trailers",
        expect: "100-continue",
        "x-kept": "1",
      },
    }),
  );
  assert.equal(await response.text(), "hop");
  assert.equal(response.headers.get("x-internal"), null);
  assert.equal(response.headers.get("keep-alive"), null);
  assert.equal(received.headers["x-client-hop"], undefined);
  assert.equal(received.headers["proxy-authorization"], undefined);
  assert.equal(received.headers.te, undefined);
  assert.equal(received.headers.expect, undefined);
  assert.equal(received.headers["x-kept"], "1");
});

test("returns a body the browser can read when the release compresses it", async () => {
  const response = await proxy()(
    new Request("https://app.example/compressed", { headers: { "accept-encoding": "gzip, br" } }),
  );
  assert.equal(received.headers["accept-encoding"], "identity");
  assert.equal(response.headers.get("content-encoding"), null);
  assert.equal(await response.text(), "unzipped");
});

test("names the release it cannot reach", async () => {
  const closed = http.createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${closed.address().port}`;
  await new Promise((resolve) => closed.close(resolve));

  await assert.rejects(createProxy(origin)(new Request("https://app.example/")), (error) => {
    assert.match(error.message, new RegExp(`release at ${origin}/\\. Check that it is running`));
    assert.ok(error.cause);
    return true;
  });
});

test("rejects an origin it cannot proxy to, with the fix", () => {
  for (const origin of [
    "127.0.0.1:3001",
    "ftp://127.0.0.1",
    "http://127.0.0.1:3001/app",
    "http://127.0.0.1:3001/?a=1",
    "http://127.0.0.1:3001?",
    "http://user:pass@127.0.0.1:3001",
    undefined,
  ]) {
    assert.throws(() => createProxy(origin), /Pass `origin` as an http or https origin/, origin);
  }
  assert.doesNotThrow(() => createProxy("https://release-a.internal"));
  assert.doesNotThrow(() => createProxy("http://127.0.0.1:3001/"));
});
