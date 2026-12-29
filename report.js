// The report page: reads the watchlist from the Letterboxd tab, loads London listings,
// matches them, and shows the result with filters.

import { loadDataset, loadStreaming } from "./lib/dataset.js";
import { londonYear } from "./lib/dates.js";
import { extractListings, venuesWithListings } from "./lib/listings.js";
import { findMatches } from "./lib/matching.js";
import { escapeHtml, newReleaseCutoff, renderResults, renderStreaming } from "./lib/render.js";
import { confirmIds, matchStreaming, SERVICES, streamingCandidates } from "./lib/streaming.js";
import { fetchWatchlistPage, readWatchlist } from "./lib/watchlist.js";

const $ = (id) => document.getElementById(id);
const plural = (n, word) => `${n.toLocaleString("en-GB")} ${word}${n === 1 ? "" : "s"}`;
const paint = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

// ?tab=…&user=… is set by the popup; it's used once, then the saved watchlist takes over.
const params = new URLSearchParams(location.search);
let pendingTab = params.has("tab") ? { tabId: Number(params.get("tab")), user: params.get("user") } : null;

let favourites = new Set();
let filters = { fav: false, old: false };
let venues = []; // [{id, name, films}] for the venue picker
let watchlistSize = 0;
let cinemaEyebrow = "London cinemas";
let cinemaWarning = "";
let streamFilters = { netflix: true, prime: true };
let streamingRun = 0; // so a slow earlier load can't overwrite a newer one
let view = null; // the film being looked at on its own (like "f12"), or null for the overview
let unticked = new Set(); // films hidden via their checkbox, by stable key; kept between refreshes

// ---------------------------------------------------------------------------------------
// Progress

function setStatus(text, { fraction = null, detail = "" } = {}) {
  $("status").hidden = false;
  $("status").classList.remove("error");
  $("status-text").textContent = text;
  $("status-detail").textContent = detail;
  $("status-bar").parentElement.hidden = fraction === null;
  $("status-bar").style.width = `${Math.round((fraction ?? 0) * 100)}%`;
}

/** "all" shows the toggles, "refresh" only the refresh button, "none" hides the whole row. */
function showControls(mode) {
  $("filters").hidden = mode === "none";
  for (const id of ["filter-fav", "filter-old", "choose-venues"]) $(id).closest("label, button").hidden = mode !== "all";
  if (mode !== "all") $("reset-ticks").hidden = true;
}

function showError(error) {
  console.error(error);
  $("status").hidden = false;
  $("status").classList.add("error");
  $("status-text").textContent = "That didn't work.";
  $("status-bar").parentElement.hidden = true;
  $("status-detail").textContent = error.message;
  $("headline").textContent = "Couldn't finish";
  $("refresh").disabled = false;
  showControls("refresh");
}

// ---------------------------------------------------------------------------------------
// Steps

async function getWatchlist() {
  const { watchlist: saved } = await chrome.storage.local.get("watchlist");

  if (pendingTab) {
    const { tabId, user } = pendingTab;
    pendingTab = null;
    try {
      setStatus("Reading your watchlist…", { fraction: 0 });
      const fetchPage = async (page) => {
        const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: fetchWatchlistPage, args: [user, page] });
        return result?.result ?? { error: "the Letterboxd tab didn't answer" };
      };
      const films = await readWatchlist(fetchPage, (done, total) =>
        setStatus("Reading your watchlist…", { fraction: done / total, detail: `Page ${done} of ${total}` }));
      if (!films.length) throw new Error("no films were found on that page. Is the watchlist empty, or private while you're logged out?");
      const watchlist = { user, films, savedAt: Date.now() };
      await chrome.storage.local.set({ watchlist });
      history.replaceState(null, "", "report.html");
      return { watchlist, note: null };
    } catch (e) {
      if (!saved) throw new Error(`Couldn't read the watchlist from Letterboxd: ${e.message} Open your watchlist on letterboxd.com and click the extension again.`);
      const when = new Date(saved.savedAt).toLocaleDateString(undefined, { day: "numeric", month: "long" });
      return { watchlist: saved, note: `Couldn't read your watchlist from Letterboxd (${e.message}), so this uses the copy saved on ${when}.` };
    }
  }

  if (!saved) {
    throw new Error("There's no watchlist yet. Open your watchlist on letterboxd.com, then click the extension icon and choose “Find screenings”.");
  }
  return { watchlist: saved, note: null };
}

async function run({ refresh }) {
  showControls("none");
  $("refresh").disabled = true;
  $("results").replaceChildren();
  cinemaWarning = "";
  showTab();

  const { watchlist, note } = await getWatchlist();
  watchlistSize = watchlist.films.length;
  $("tabs").hidden = false;
  showStreaming(watchlist, refresh); // alongside the listings, so neither waits for the other

  setStatus("Getting the London listings…", { fraction: 0 });
  const { dataset, warning } = await loadDataset({
    refresh,
    onProgress: (loaded, total) => setStatus("Downloading the London listings…", {
      fraction: total ? loaded / total : null,
      detail: total ? `${(loaded / 1e6).toFixed(0)} of ${(total / 1e6).toFixed(0)} MB. This only happens when there's a new release.` : "",
    }),
  });

  setStatus("Matching your films…");
  await paint();
  const now = Date.now();
  const listings = extractListings(dataset, null, now);
  const matches = findMatches(watchlist.films, listings);

  const filmsByVenue = new Map();
  for (const m of matches) {
    for (const s of m.listing.screenings) {
      if (!filmsByVenue.has(s.venueId)) filmsByVenue.set(s.venueId, new Set());
      filmsByVenue.get(s.venueId).add(m.film);
    }
  }
  venues = venuesWithListings(dataset, listings).map((v) => ({ ...v, films: filmsByVenue.get(v.id)?.size ?? 0 }));

  const films = new Set(matches.map((m) => m.film)).size;
  cinemaEyebrow = `London · ${plural(venues.length, "cinema")} checked`;
  $("n-cinemas").textContent = films;
  $("results").innerHTML = renderResults(matches, now);
  $("status").hidden = true;

  cinemaWarning = [note, warning].filter(Boolean).join(" ");
  showTab();

  const updated = dataset.generatedAt ? ` · listings updated ${new Date(dataset.generatedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "";
  $("meta").innerHTML = `${escapeHtml(watchlist.user)}'s watchlist (${plural(watchlist.films.length, "film")})`
    + (films ? ` · <span id="screening-count"></span>` : "") + escapeHtml(updated);

  if (films) {
    $("old-hint").textContent = `hides ${newReleaseCutoff(now)}–${londonYear(now)} releases`;
    showControls("all");
    for (const card of document.querySelectorAll(".film")) setTicked(card, !unticked.has(card.dataset.key));
    view = viewFromHash(); // also opens a shared #film=… link directly
    applyFilters();
  } else {
    $("headline").textContent = `None of your ${plural(watchlistSize, "film")} are showing`;
    showControls("refresh");
  }
  $("refresh").disabled = false;
}

async function start(options) {
  try {
    await run(options);
  } catch (e) {
    showError(e);
  }
}

// ---------------------------------------------------------------------------------------
// Streaming tab

async function showStreaming(watchlist, refresh) {
  const run = ++streamingRun;
  $("stream-headline").textContent = "Checking Netflix and Prime Video…";
  $("stream-meta").textContent = "";
  $("stream-filters").hidden = true;
  $("streaming").replaceChildren();
  $("n-streaming").textContent = "";
  try {
    const { catalogue, warning } = await loadStreaming({ refresh });
    if (run !== streamingRun) return;
    const ids = await confirmStreamingIds(watchlist.films, catalogue, run);
    if (run !== streamingRun) return;
    const matches = matchStreaming(watchlist.films, catalogue, ids);
    $("streaming").innerHTML = renderStreaming(matches);
    $("n-streaming").textContent = matches.length;
    const updated = new Date(catalogue.generatedAt);
    const stale = Date.now() - updated > 3 * 24 * 60 * 60 * 1000;
    $("stream-meta").textContent = `Included with a UK subscription, not rent or buy · list updated `
      + updated.toLocaleDateString("en-GB", { day: "numeric", month: "short" })
      + (stale ? " (getting old, so check before relying on it)" : "")
      + (warning ? ` · ${warning}` : "");
    $("stream-filters").hidden = !matches.length;
    applyStreamFilters();
  } catch (e) {
    if (run !== streamingRun) return;
    console.error(e);
    $("stream-headline").textContent = "Streaming isn't available";
    $("stream-meta").textContent = e.message;
  }
}

/** Reads each candidate's exact TMDB id from its Letterboxd page. Needed once per film, then saved. */
async function confirmStreamingIds(films, catalogue, run) {
  const { tmdbIds = {} } = await chrome.storage.local.get("tmdbIds");
  const urls = streamingCandidates(films, catalogue).map((c) => c.film.url);
  const fetchText = async (url) => {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) throw new Error(`Letterboxd answered ${res.status}`);
    return res.text();
  };
  await confirmIds(urls, tmdbIds, fetchText, (done, total) => {
    if (run !== streamingRun) return;
    $("stream-meta").textContent = `Checking these are the right films… ${done} of ${total}. Only needed once per film.`;
    if (done % 10 === 0) chrome.storage.local.set({ tmdbIds }); // keep progress if the tab is closed
  });
  await chrome.storage.local.set({ tmdbIds });
  return tmdbIds;
}

function applyStreamFilters() {
  const cards = [...document.querySelectorAll(".stream-card")];
  let shown = 0;
  for (const card of cards) {
    card.hidden = !card.dataset.services.split(" ").some((key) => streamFilters[key]);
    if (!card.hidden) shown++;
  }
  const chosen = SERVICES.filter((s) => streamFilters[s.key]).map((s) => s.label);
  $("stream-headline").textContent = `${shown} of your ${watchlistSize} watchlist films ${shown === 1 ? "is" : "are"} on `
    + (chosen.join(" or ") || "the services you've ticked");
  const empty = $("stream-empty");
  if (empty) empty.hidden = chosen.length > 0;
  for (const s of SERVICES) $(`stream-${s.key}`).checked = streamFilters[s.key];
}

/** Shows the tab named by the URL, so the browser's back button moves between them. */
function showTab() {
  const streaming = location.hash === "#streaming";
  $("cinema-head").hidden = $("results").hidden = streaming;
  $("stream-head").hidden = $("streaming").hidden = !streaming;
  $("warning").textContent = cinemaWarning;
  $("warning").hidden = streaming || !cinemaWarning;
  $("eyebrow").textContent = streaming ? "UK streaming" : cinemaEyebrow;
  $("tab-cinemas").toggleAttribute("aria-current", false);
  $("tab-streaming").toggleAttribute("aria-current", false);
  $(streaming ? "tab-streaming" : "tab-cinemas").setAttribute("aria-current", "page");
}

// ---------------------------------------------------------------------------------------
// Filters

async function saveSettings() {
  await chrome.storage.local.set({ favouriteVenues: [...favourites], filters, untickedFilms: [...unticked] });
}

function setTicked(card, ticked) {
  card.classList.toggle("off", !ticked);
  card.querySelector(".pick input").checked = ticked;
}

/** Hides screenings, days and films that don't pass the toggles, and updates every count. */
function applyFilters() {
  const rows = [...document.querySelectorAll(".rows li")];
  const cards = [...document.querySelectorAll(".film")];
  const off = new Set(cards.filter((c) => c.classList.contains("off")).map((c) => c.dataset.film));
  const byFilm = new Map();
  let shown = 0;
  for (const row of rows) {
    const ids = row.dataset.films.split(" ");
    const passes = (!filters.fav || favourites.has(row.dataset.venue)) && (!filters.old || row.dataset.new === "0");
    // On a film's own page, show just that film (ticked or not). Otherwise a double bill
    // stays while at least one of its films is still ticked.
    row.hidden = view ? !(passes && ids.includes(view)) : !(passes && ids.some((id) => !off.has(id)));
    if (!passes) continue;
    if (!row.hidden) shown++;
    for (const id of ids) {
      if (!byFilm.has(id)) byFilm.set(id, []);
      byFilm.get(id).push(row);
    }
  }
  for (const list of document.querySelectorAll(".rows")) {
    list.hidden = list.previousElementSibling.hidden = ![...list.children].some((li) => !li.hidden);
  }

  let films = 0;
  for (const card of cards) {
    const filmRows = byFilm.get(card.dataset.film);
    card.hidden = !filmRows;
    if (!filmRows) continue;
    if (!off.has(card.dataset.film)) films++;
    card.querySelector(".count").textContent = plural(filmRows.length, "screening");
    card.querySelector(".next").textContent = filmRows[0].dataset.when;
  }
  $("films-section").hidden = $("headline").hidden = $("meta").hidden = Boolean(view);
  $("film-head").hidden = !view;
  if (view) showHead(view, rows.filter((r) => !r.hidden));

  $("headline").textContent = `${films} of your ${watchlistSize} watchlist films ${films === 1 ? "is" : "are"} showing`;
  const count = $("screening-count");
  if (count) count.textContent = `${plural(shown, "upcoming screening")}`;

  const empty = $("no-results");
  if (empty) {
    empty.hidden = shown > 0;
    empty.textContent = filters.fav && favourites.size === 0
      ? "You haven't chosen any favourite cinemas yet. Use “Choose cinemas…” to pick some."
      : "No screenings match these filters.";
  }
  $("filter-fav").checked = filters.fav;
  $("filter-old").checked = filters.old;
  $("reset-ticks").hidden = off.size === 0;
  $("reset-ticks").textContent = `Show all films (${off.size} hidden)`;
}

/** The header of a single film's view: back link, poster, name and a one-line summary. */
function showHead(id, visibleRows) {
  const card = document.querySelector(`.film[data-film="${id}"]`);
  const make = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const year = card.querySelector(".year");
  const cinemas = new Set(visibleRows.map((r) => r.dataset.venue)).size;
  const info = make("p", { className: "ft-info", textContent: visibleRows.length
    ? `${plural(visibleRows.length, "screening")} at ${plural(cinemas, "cinema")} · next ${visibleRows[0].dataset.when}`
    : "No screenings match your filters." });
  const letterboxd = card.querySelector(".letterboxd");
  if (letterboxd) info.append(" · ", letterboxd.cloneNode(true));
  const badge = card.querySelector(".badge");
  if (badge) info.append(" ", badge.cloneNode(true));
  $("film-head").replaceChildren(
    make("a", { className: "back", href: "#", textContent: "← All films" }),
    make("div", { className: "film-title" },
      card.querySelector("img, .no-poster").cloneNode(true),
      make("div", {}, make("p", { className: "ft-name" }, card.querySelector("h3 a").textContent, ...(year ? [" ", year.cloneNode(true)] : [])), info)),
  );
}

function viewFromHash() {
  const m = /^#film=(f\d+)$/.exec(location.hash);
  return m && document.querySelector(`.film[data-film="${m[1]}"]`) ? m[1] : null;
}

// Opening a film changes the URL hash, so the browser's back button returns to the overview.
window.addEventListener("hashchange", () => {
  showTab();
  if (location.hash === "#streaming") window.scrollTo(0, 0);
  const next = viewFromHash();
  if (next === view) return;
  const left = view;
  view = next;
  applyFilters();
  if (view) window.scrollTo(0, 0);
  else if (location.hash !== "#streaming") {
    const card = left && document.querySelector(`.film[data-film="${left}"]`);
    if (card && !card.hidden) card.scrollIntoView({ block: "center" });
  }
});

function buildVenueList() {
  const list = $("venue-list");
  list.replaceChildren();
  const rank = (v) => (favourites.has(v.id) ? 0 : v.films ? 1 : 2);
  const sorted = [...venues].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "en"));
  for (const v of sorted) {
    const item = document.createElement("li");
    item.dataset.name = v.name.toLowerCase();
    const label = document.createElement("label");
    const box = Object.assign(document.createElement("input"), { type: "checkbox", value: v.id, checked: favourites.has(v.id) });
    label.append(box, v.name);
    if (v.films) label.append(Object.assign(document.createElement("span"), { className: "n", textContent: `${v.films.toLocaleString("en-GB")} of your film${v.films === 1 ? "" : "s"}` }));
    item.append(label);
    list.append(item);
  }
}

function openVenueDialog() {
  $("venue-search").value = "";
  buildVenueList();
  $("venue-dialog").showModal();
}

function setupControls() {
  $("filter-fav").addEventListener("change", (e) => {
    filters.fav = e.target.checked;
    saveSettings();
    applyFilters();
    if (filters.fav && favourites.size === 0) openVenueDialog();
  });
  $("filter-old").addEventListener("change", (e) => {
    filters.old = e.target.checked;
    saveSettings();
    applyFilters();
  });
  $("choose-venues").addEventListener("click", openVenueDialog);
  $("results").addEventListener("change", (e) => {
    const card = e.target.closest?.(".film");
    if (!card || !e.target.matches(".pick input")) return;
    setTicked(card, e.target.checked);
    if (e.target.checked) unticked.delete(card.dataset.key); else unticked.add(card.dataset.key);
    saveSettings();
    applyFilters();
  });
  $("reset-ticks").addEventListener("click", () => {
    unticked.clear();
    for (const card of document.querySelectorAll(".film")) setTicked(card, true);
    saveSettings();
    applyFilters();
  });
  $("refresh").addEventListener("click", () => start({ refresh: true }));

  for (const { key } of SERVICES) {
    $(`stream-${key}`).addEventListener("change", (e) => {
      streamFilters[key] = e.target.checked;
      chrome.storage.local.set({ streamFilters });
      applyStreamFilters();
    });
  }

  $("venue-search").addEventListener("input", (e) => {
    const query = e.target.value.trim().toLowerCase();
    for (const item of $("venue-list").children) item.hidden = Boolean(query) && !item.dataset.name.includes(query);
  });
  $("venue-list").addEventListener("change", (e) => {
    if (e.target.checked) favourites.add(e.target.value);
    else favourites.delete(e.target.value);
    saveSettings();
    applyFilters();
  });
  $("venue-clear").addEventListener("click", () => {
    favourites.clear();
    for (const box of $("venue-list").querySelectorAll("input")) box.checked = false;
    saveSettings();
    applyFilters();
  });
}

// ---------------------------------------------------------------------------------------

const stored = await chrome.storage.local.get(["favouriteVenues", "filters", "untickedFilms", "streamFilters"]);
streamFilters = { ...streamFilters, ...stored.streamFilters };
favourites = new Set(stored.favouriteVenues ?? []);
unticked = new Set(stored.untickedFilms ?? []);
filters = { fav: false, old: false, ...stored.filters };
setupControls();
start({ refresh: false });
