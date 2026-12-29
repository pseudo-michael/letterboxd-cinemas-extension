import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmIds, matchStreaming, parseTmdbId, streamingCandidates } from "../lib/streaming.js";
import { renderStreaming } from "../lib/render.js";

const film = (title, year, url = `https://letterboxd.com/film/${title}-${year}/`) => ({ title, year, url });
// rows are [tmdbId, title, originalTitle, year, serviceBits, posterPath]
const catalogue = { films: [
  [1, "Heat", null, 1995, 3, "/heat.jpg"],
  [2, "Spirited Away", "千と千尋の神隠し", 2001, 1, null],
  [3, "The Lives of Others", "Das Leben der Anderen", 2006, 2, "/l.jpg"],
  [4, "The Assassin", null, 2015, 1, null],
  [5, "I Am Love", null, 2010, 2, null],
  [6, "No Year", null, null, 1, null],
] };
const titles = (matches) => matches.map((m) => m.film.title);

test("candidates share a title and are released within a year", () => {
  const found = streamingCandidates([film("Heat", 1995), film("I Am Love", 2009), film("Heat", 1986), film("No Year", null)], catalogue);
  assert.deepEqual(found.map((c) => c.film.title), ["Heat", "I Am Love"]);
});

test("the exact id rejects a different film with the same title and year", () => {
  const assassin = film("The Assassin", 2015);
  assert.deepEqual(matchStreaming([assassin], catalogue, { [assassin.url]: 999 }), []);
});

test("the exact id recovers a film dated a year apart", () => {
  const love = film("I Am Love", 2009);
  const [match] = matchStreaming([love], catalogue, { [love.url]: 5 });
  assert.deepEqual([match.services, match.unconfirmed], [["prime"], false]);
});

test("without an id, only an exact year counts, and it's flagged", () => {
  const found = matchStreaming([film("Heat", 1995), film("I Am Love", 2009)], catalogue, {});
  assert.deepEqual(titles(found), ["Heat"]);
  assert.equal(found[0].unconfirmed, true);
  assert.deepEqual(found[0].services, ["netflix", "prime"]);
});

test("a TV series (id 0) never matches a film", () => {
  const heat = film("Heat", 1995);
  assert.deepEqual(matchStreaming([heat], catalogue, { [heat.url]: 0 }), []);
});

test("original-language titles and leading articles are handled; results are A to Z", () => {
  const found = matchStreaming([film("Spirited Away", 2001), film("Das Leben der Anderen", 2006), film("Lives of Others", 2006)], catalogue);
  assert.deepEqual(titles(found), ["Das Leben der Anderen", "Lives of Others", "Spirited Away"]);
});

test("reads the id from a Letterboxd page", () => {
  assert.equal(parseTmdbId('<body data-tmdb-type="movie" data-tmdb-id="603">'), 603);
  assert.equal(parseTmdbId('<body data-tmdb-id="1399" data-tmdb-type="tv">'), 0);
  assert.equal(parseTmdbId("<title>Just a moment...</title>"), null);
});

test("looks up only unknown films, keeps failures for next time, and backs off", async () => {
  const asked = [];
  const ids = { a: 1 };
  await confirmIds(["a", "b", "b", "c"], ids, async (url) => {
    asked.push(url);
    if (url === "c") throw new Error("403");
    return 'data-tmdb-id="2" data-tmdb-type="movie"';
  });
  assert.deepEqual(asked.sort(), ["b", "c"]);
  assert.deepEqual(ids, { a: 1, b: 2 });

  let calls = 0;
  const urls = Array.from({ length: 100 }, (_, i) => `u${i}`);
  await confirmIds(urls, {}, async () => { calls++; throw new Error("blocked"); });
  assert.ok(calls < 12, `stopped after ${calls} tries`);
});

test("streaming cards link to Letterboxd and each service, escaped, and say when unconfirmed", () => {
  const html = renderStreaming(matchStreaming([film("Heat", 1995, "https://letterboxd.com/film/heat/")], catalogue));
  assert.match(html, /data-services="netflix prime"/);
  assert.match(html, /href="https:\/\/letterboxd\.com\/film\/heat\/"/);
  assert.match(html, /netflix\.com\/search\?q=Heat/);
  assert.match(html, /amazon\.co\.uk\/s\?k=Heat&amp;i=instant-video/);
  assert.match(html, /Couldn't confirm|Couldn&#39;t confirm/);
  assert.ok(!renderStreaming([{ film: film("<b>", 2000), services: ["netflix"], posterPath: null, unconfirmed: false }]).includes("<b>"));
  assert.match(renderStreaming([]), /None of your films/);
});
