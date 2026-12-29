// Matching the watchlist against the daily Netflix / Prime Video list (see
// scripts/build-streaming.mjs). Pure (network access is passed in), so it can be tested without
// a browser.
//
// Titles alone aren't enough: different films share a title and year, and the same film is
// sometimes dated a year apart. So titles only pick the *candidates*, and each candidate is then
// confirmed by its exact TMDB id, read from its Letterboxd page once and remembered.

import { normalize } from "./matching.js";

export const SERVICES = [
  { key: "netflix", bit: 1, label: "Netflix" },
  { key: "prime", bit: 2, label: "Prime Video" },
];

/** Watchlist films that share a title with something in the list, released within a year of it. */
export function streamingCandidates(watchlist, catalogue) {
  const titles = new Map();
  for (const row of catalogue.films) {
    const [, title, originalTitle, year] = row;
    if (!year) continue;
    for (const name of [title, originalTitle]) {
      if (!name) continue;
      const key = normalize(name);
      if (!titles.has(key)) titles.set(key, []);
      titles.get(key).push(row);
    }
  }
  const candidates = [];
  for (const film of watchlist) {
    if (!film.year) continue; // unreleased films can't be streaming
    const rows = (titles.get(normalize(film.title)) ?? []).filter((row) => Math.abs(row[3] - film.year) <= 1);
    if (rows.length) candidates.push({ film, rows });
  }
  return candidates;
}

/**
 * @param ids  {[letterboxdUrl]: tmdbId}; 0 means "not a film" (a TV series), missing means unknown
 * @returns {{film: object, services: string[], posterPath: string|null, unconfirmed: boolean}[]} A to Z
 */
export function matchStreaming(watchlist, catalogue, ids = {}) {
  const byId = new Map(catalogue.films.map((row) => [row[0], row]));
  const matches = [];
  for (const { film, rows } of streamingCandidates(watchlist, catalogue)) {
    const id = ids[film.url];
    let found;
    if (id === undefined) found = rows.filter((row) => row[3] === film.year); // couldn't look it up
    else found = byId.has(id) ? [byId.get(id)] : [];
    if (!found.length) continue;
    const bits = found.reduce((all, row) => all | row[4], 0);
    matches.push({
      film,
      services: SERVICES.filter((s) => bits & s.bit).map((s) => s.key),
      posterPath: found.find((row) => row[5])?.[5] ?? null,
      unconfirmed: id === undefined,
    });
  }
  return matches.sort((a, b) => a.film.title.localeCompare(b.film.title, "en"));
}

/** The film's TMDB id from its Letterboxd page: 0 for a TV series, null if the page didn't say. */
export function parseTmdbId(html) {
  const id = /data-tmdb-id="(\d+)"/.exec(html);
  const type = /data-tmdb-type="(\w+)"/.exec(html);
  if (!id || !type) return null;
  return type[1] === "movie" ? Number(id[1]) : 0;
}

/**
 * Looks up each url not already in `ids` and adds it. Gives up after several failures in a row,
 * rather than keep asking a site that's refusing.
 * @param fetchText  (url) => Promise<string>, rejecting if the page couldn't be fetched
 */
export async function confirmIds(urls, ids, fetchText, onProgress = () => {}, concurrency = 3) {
  const todo = [...new Set(urls)].filter((url) => url && ids[url] === undefined);
  let next = 0, done = 0, failuresInARow = 0;
  const worker = async () => {
    while (next < todo.length && failuresInARow < 6) {
      const url = todo[next++];
      let id = null;
      try {
        id = parseTmdbId(await fetchText(url));
      } catch {
        // left unknown; tried again next time
      }
      if (id === null) failuresInARow++;
      else {
        ids[url] = id;
        failuresInARow = 0;
      }
      onProgress(++done, todo.length);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return ids;
}
