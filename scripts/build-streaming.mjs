// Builds the list of films included with Netflix or Prime Video in the UK.
// Runs daily in GitHub Actions (.github/workflows/streaming.yml), which publishes the result
// to the `data` branch; the extension downloads it from there, so users need no API key.
//
//   TMDB_API_KEY=... node scripts/build-streaming.mjs out/streaming-gb.json
//
// Data: TMDB (https://www.themoviedb.org); its streaming availability comes from JustWatch.
// This script's logs are public: never print a request URL, which can contain the key.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const API = "https://api.themoviedb.org/3";
const MAX_PAGES = 500; // TMDB won't page further than this

// Subscription services only: "Amazon Video" (rent/buy) and "... Amazon Channel" add-ons don't match.
export const SERVICES = [
  { key: "netflix", bit: 1, name: /^netflix( (basic|standard) with ads)?$/i },
  { key: "prime", bit: 2, name: /^amazon prime video( with ads)?$/i },
];

export function createClient(key, fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const bearer = key.startsWith("eyJ"); // TMDB's longer "read access token"; otherwise a plain API key
  return async function get(path, params = {}) {
    const query = new URLSearchParams(params);
    if (!bearer) query.set("api_key", key);
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetchImpl(`${API}${path}?${query}`, bearer ? { headers: { Authorization: `Bearer ${key}` } } : {});
      } catch {
        // The underlying error can quote the URL, so it is deliberately not passed on.
        if (attempt >= 5) throw new Error(`TMDB ${path}: couldn't connect`);
        await sleep(attempt * 1000);
        continue;
      }
      if (res.ok) return res.json();
      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        await sleep((Number(res.headers.get("retry-after")) || attempt) * 1000);
        continue;
      }
      throw new Error(`TMDB ${path} answered ${res.status}${res.status === 401 ? " (is the TMDB_API_KEY secret right?)" : ""}`);
    }
  };
}

/** TMDB's UK provider ids for each service, looked up by name. */
export async function providerIds(get) {
  const { results } = await get("/watch/providers/movie", { watch_region: "GB", language: "en-GB" });
  return SERVICES.map((service) => {
    const found = results.filter((p) => service.name.test(p.provider_name));
    if (!found.length) throw new Error(`TMDB lists no UK provider for ${service.key}`);
    return { ...service, ids: found.map((p) => p.provider_id), names: found.map((p) => p.provider_name) };
  });
}

async function inBatches(items, size, task) {
  const results = [];
  for (let i = 0; i < items.length; i += size) results.push(...(await Promise.all(items.slice(i, i + size).map(task))));
  return results;
}

/** Every film for `params`, split into release-year ranges when there are too many pages. */
export async function discoverAll(get, params, range = null) {
  const query = range
    ? { ...params, "primary_release_date.gte": `${range[0]}-01-01`, "primary_release_date.lte": `${range[1]}-12-31` }
    : params;
  const first = await get("/discover/movie", { ...query, page: 1 });
  if (first.total_pages > MAX_PAGES) {
    const [from, to] = range ?? [1870, 2100];
    if (from === to) throw new Error(`more than ${MAX_PAGES} pages of films from ${from} alone`);
    if (!range) return discoverAll(get, params, [from, to]);
    const middle = Math.floor((from + to) / 2);
    return [...(await discoverAll(get, params, [from, middle])), ...(await discoverAll(get, params, [middle + 1, to]))];
  }
  const rest = Array.from({ length: Math.max(0, first.total_pages - 1) }, (_, i) => i + 2);
  const pages = await inBatches(rest, 8, (page) => get("/discover/movie", { ...query, page }));
  return [first, ...pages].flatMap((p) => p.results);
}

/** Looks a random sample up film by film, to confirm the service really does include them. */
async function spotCheck(get, service, films, size, random) {
  const pool = [...films];
  const sample = [];
  while (sample.length < size && pool.length) sample.push(...pool.splice(Math.floor(random() * pool.length), 1));
  const confirmed = await inBatches(sample, 8, async (film) => {
    const gb = (await get(`/movie/${film.id}/watch/providers`)).results?.GB ?? {};
    const included = [...(gb.flatrate ?? []), ...(gb.ads ?? []), ...(gb.free ?? [])];
    return included.some((p) => service.ids.includes(p.provider_id));
  });
  return { confirmed: confirmed.filter(Boolean).length, sampled: sample.length };
}

export async function buildCatalogue(get, { minFilms = 1000, sampleSize = 40, random = Math.random, log = () => {} } = {}) {
  const films = new Map(); // tmdb id -> [id, title, originalTitle, year, serviceBits, posterPath]
  const summary = {};
  for (const service of await providerIds(get)) {
    const found = await discoverAll(get, {
      watch_region: "GB",
      with_watch_providers: service.ids.join("|"),
      language: "en-US", // Letterboxd shows US titles, so match on those
      include_adult: "false",
      sort_by: "primary_release_date.desc",
    });
    const unique = [...new Map(found.map((f) => [f.id, f])).values()];
    // Far too few films means something is broken: fail, and yesterday's list stays published.
    if (unique.length < minFilms) throw new Error(`only ${unique.length} films for ${service.key}; expected at least ${minFilms}`);

    const check = await spotCheck(get, service, unique, sampleSize, random);
    log(`${service.key}: ${unique.length} films from ${service.names.join(", ")}; spot check ${check.confirmed}/${check.sampled}`);
    if (check.confirmed < check.sampled * 0.85) {
      throw new Error(`spot check failed for ${service.key}: only ${check.confirmed} of ${check.sampled} films are really included`);
    }
    summary[service.key] = { providers: service.names, films: unique.length, spotCheck: check };

    for (const f of unique) {
      const row = films.get(f.id);
      if (row) row[4] |= service.bit;
      else {
        const original = f.original_title && f.original_title !== f.title ? f.original_title : null;
        const year = Number((f.release_date ?? "").slice(0, 4)) || null;
        films.set(f.id, [f.id, f.title, original, year, service.bit, f.poster_path ?? null]);
      }
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    region: "GB",
    source: "TMDB; streaming availability from JustWatch",
    services: summary,
    films: [...films.values()].sort((a, b) => a[0] - b[0]),
  };
}

async function main() {
  const [out] = process.argv.slice(2);
  if (!out) throw new Error("usage: node scripts/build-streaming.mjs <output.json>");
  const key = process.env.TMDB_API_KEY?.trim();
  if (!key) throw new Error("TMDB_API_KEY is not set. Add it under the repository's Settings > Secrets and variables > Actions.");
  const catalogue = await buildCatalogue(createClient(key), { log: console.log });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(catalogue));
  console.log(`wrote ${catalogue.films.length} films to ${out}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
