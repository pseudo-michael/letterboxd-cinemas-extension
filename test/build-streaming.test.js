import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCatalogue, createClient, discoverAll, providerIds, SERVICES } from "../scripts/build-streaming.mjs";

const PROVIDERS = [
  { provider_id: 8, provider_name: "Netflix" },
  { provider_id: 1796, provider_name: "Netflix Standard with Ads" },
  { provider_id: 9, provider_name: "Amazon Prime Video" },
  { provider_id: 10, provider_name: "Amazon Video" },          // rent/buy: must not count
  { provider_id: 201, provider_name: "MUBI Amazon Channel" },  // paid add-on: must not count
  { provider_id: 175, provider_name: "Netflix Kids" },
];
const movie = (id, title, extra = {}) => ({ id, title, original_title: title, release_date: "2000-05-01", poster_path: `/p${id}.jpg`, ...extra });

/** A stand-in for TMDB: `catalogue` maps a provider list ("8|1796") to films; `included` says who really streams each. */
function fakeGet(catalogue, included = () => true) {
  return async (path, params = {}) => {
    if (path === "/watch/providers/movie") return { results: PROVIDERS };
    if (path === "/discover/movie") return { total_pages: 1, results: catalogue[params.with_watch_providers] };
    const id = Number(path.split("/")[2]);
    return { results: { GB: included(id) ? { flatrate: [{ provider_id: 8 }, { provider_id: 9 }] } : { rent: [{ provider_id: 9 }] } } };
  };
}

test("only subscription services count, not the Amazon store or paid channels", async () => {
  const [netflix, prime] = await providerIds(fakeGet({}));
  assert.deepEqual(netflix.ids, [8, 1796]);
  assert.deepEqual(prime.ids, [9]);
  assert.deepEqual(SERVICES.map((s) => s.key), ["netflix", "prime"]);
});

test("merges the two services into one row per film", async () => {
  const list = await buildCatalogue(fakeGet({
    "8|1796": [movie(1, "Both"), movie(2, "Netflix only", { original_title: "Solo Netflix" }), movie(1, "Both")],
    "9": [movie(1, "Both"), movie(3, "Prime only", { release_date: "", poster_path: null })],
  }), { minFilms: 1 });
  assert.deepEqual(list.films, [
    [1, "Both", null, 2000, 3, "/p1.jpg"],
    [2, "Netflix only", "Solo Netflix", 2000, 1, "/p2.jpg"],
    [3, "Prime only", null, null, 2, null],
  ]);
  assert.equal(list.services.netflix.films, 2);
  assert.deepEqual(list.services.prime.spotCheck, { confirmed: 2, sampled: 2 });
  assert.equal(list.region, "GB");
});

test("refuses to publish a suspiciously small list", async () => {
  const get = fakeGet({ "8|1796": [movie(1, "A")], "9": [movie(2, "B")] });
  await assert.rejects(buildCatalogue(get, { minFilms: 1000 }), /only 1 films for netflix/);
});

test("refuses to publish if the sample shows films aren't really included", async () => {
  const films = Array.from({ length: 50 }, (_, i) => movie(i + 1, `F${i}`));
  const get = fakeGet({ "8|1796": films, "9": films }, (id) => id % 2 === 0); // half are rent-only
  await assert.rejects(buildCatalogue(get, { minFilms: 1 }), /spot check failed/);
});

test("splits by release year when TMDB has more pages than it will serve", async () => {
  const calls = [];
  const get = async (path, params) => {
    calls.push(params);
    const from = params["primary_release_date.gte"], to = params["primary_release_date.lte"];
    const span = from ? Number(to.slice(0, 4)) - Number(from.slice(0, 4)) : Infinity;
    if (span > 120) return { total_pages: 900, results: [] };
    return { total_pages: 2, results: [{ id: `${from}-${params.page}` }] };
  };
  const found = await discoverAll(get, { watch_region: "GB" });
  assert.equal(found.length, 4); // two year ranges of two pages each
  assert.equal(new Set(found.map((f) => f.id)).size, 4);
});

test("retries when rate limited and never puts the key in an error", async () => {
  const key = "0123456789abcdef0123456789abcdef";
  const response = (status) => ({ ok: status === 200, status, headers: { get: () => "1" }, json: async () => ({ fine: true }) });
  const statuses = [429, 500, 200];
  const get = createClient(key, async () => response(statuses.shift()), async () => {});
  assert.deepEqual(await get("/x"), { fine: true });

  const failing = createClient(key, async (url) => { throw new Error(`fetch failed for ${url}`); }, async () => {});
  await assert.rejects(failing("/x"), (e) => !e.message.includes(key));
  const unauthorised = createClient(key, async () => response(401), async () => {});
  await assert.rejects(unauthorised("/x"), (e) => /401/.test(e.message) && !e.message.includes(key));
});

test("a v3 key goes in the query, a long read token in a header", async () => {
  const seen = [];
  const fetchImpl = async (url, options) => { seen.push({ url, options }); return { ok: true, json: async () => ({}) }; };
  await createClient("abc123", fetchImpl)("/x");
  await createClient("eyJhbGciOi.token", fetchImpl)("/x");
  assert.match(seen[0].url, /api_key=abc123/);
  assert.ok(!seen[1].url.includes("eyJ"));
  assert.equal(seen[1].options.headers.Authorization, "Bearer eyJhbGciOi.token");
});
