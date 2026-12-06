"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const zlib = require("node:zlib");
const {
  negotiateEncoding,
  cacheControlFor,
  createStaticAssets
} = require("./static-assets.js");

function serve(publicFiles) {
  const { middleware } = createStaticAssets({ root: __dirname, publicFiles });
  const server = http.createServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404;
      res.end("next");
    });
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function get(server, pathname, headers = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: pathname, headers }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve({ res, body: Buffer.concat(chunks) }));
    }).on("error", reject);
  });
}

test("Brotli est préféré, puis gzip, et q=0 est respecté", () => {
  assert.equal(negotiateEncoding("gzip, deflate, br"), "br");
  assert.equal(negotiateEncoding("gzip"), "gzip");
  assert.equal(negotiateEncoding("br;q=0, gzip"), "gzip");
  assert.equal(negotiateEncoding(""), "");
});

test("seuls les bundles à empreinte sont mis en cache longtemps", () => {
  assert.match(cacheControlFor("/ptb-core.js", "1.49.0-0123abcdef"), /immutable/);
  assert.match(cacheControlFor("/app.js", "1.49.0"), /must-revalidate/);
  assert.match(cacheControlFor("/app.js", ""), /must-revalidate/);
  assert.match(cacheControlFor("/coin.png"), /max-age=604800/);
  assert.match(cacheControlFor("/coffre_ptitbac_3D_anime.glb"), /max-age=604800/);
});

test("un fichier public est servi compressé et identique une fois décompressé", async () => {
  const server = await serve(["/partie.js"]);
  try {
    const original = require("node:fs").readFileSync(`${__dirname}/partie.js`);
    const br = await get(server, "/partie.js?v=1.49.0", { "Accept-Encoding": "br, gzip" });
    assert.equal(br.res.statusCode, 200);
    assert.equal(br.res.headers["content-encoding"], "br");
    assert.match(br.res.headers["content-type"], /javascript/);
    assert.ok(br.body.length < original.length / 2, "la compression doit être efficace");
    assert.deepEqual(zlib.brotliDecompressSync(br.body), original);

    const gz = await get(server, "/partie.js", { "Accept-Encoding": "gzip" });
    assert.equal(gz.res.headers["content-encoding"], "gzip");
    assert.deepEqual(zlib.gunzipSync(gz.body), original);

    const plain = await get(server, "/partie.js");
    assert.equal(plain.res.headers["content-encoding"], undefined);
    assert.deepEqual(plain.body, original);

    const again = await get(server, "/partie.js", {
      "Accept-Encoding": "br",
      "If-None-Match": br.res.headers.etag
    });
    assert.equal(again.res.statusCode, 304);
  } finally {
    server.close();
  }
});

test("un fichier non déclaré public n'est jamais servi", async () => {
  const server = await serve(["/partie.js"]);
  try {
    for (const pathname of ["/server.js", "/package.json", "/salons.js", "/%2e%2e/etc/passwd"]) {
      const { body } = await get(server, pathname);
      assert.equal(body.toString(), "next", `${pathname} ne doit pas être servi ici`);
    }
  } finally {
    server.close();
  }
});
