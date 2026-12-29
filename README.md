# Watchlist at London Cinemas

A Chrome extension that shows which films on your Letterboxd watchlist are playing at London cinemas, and when, and which are on Netflix or Prime Video in the UK.

1. Open your watchlist on letterboxd.com.
2. Click the extension, then **Find screenings**.
3. A page opens with your films, every screening grouped by day, and booking links.
4. Click a film to see just that film's screenings; **← All films** (or your browser's back button) takes you back.

On the page you can tick **Favourite cinemas** (choose yours with **Choose cinemas…**) to show only those, and **Rescreenings only** to hide this year's and last year's releases, so you see the older films that only turn up now and then. Untick a film's checkbox to hide its screenings; it stays on the page, dimmed, and **Show all films** brings everything back. Your choices are remembered.

The **Streaming** tab lists the films on your watchlist that are included with a UK Netflix or Prime Video subscription (not rent or buy), with a toggle for each service. No account or API key is needed.

It works in Chrome, and should work in Edge, Brave and other Chromium browsers.

## Install

There's no Chrome Web Store listing, so you install it yourself. It takes a minute:

1. Go to the [latest release](../../releases/latest), download `letterboxd-cinemas-extension.zip` (not the "Source code" archives) and unzip it somewhere you'll keep it. Chrome reads the extension from that folder, so don't delete it afterwards.
2. In Chrome, go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder, the one that contains `manifest.json`. (If you used **Code → Download ZIP** instead, the folder is one level further down, inside a folder of the same name.)
5. Click the puzzle-piece icon in Chrome's toolbar and pin **Watchlist at London Cinemas**.

To update, download the new zip, replace the folder's contents, and press the refresh icon on the extension's card at `chrome://extensions`.

## What it does with your data

- **Your watchlist** is read from the Letterboxd tab you're on, by the extension itself. This works for private watchlists too, because you're already logged in. Nothing is sent anywhere. A copy is kept in your browser so you can reopen the report later.
- **London listings** are downloaded from [Clusterflick](https://clusterflick.com)'s public data on GitHub (about 27 MB, kept in your browser and refreshed when there's a new release, at most every three hours). GitHub can see that you downloaded a public file; the file contains nothing about you.
- **The Netflix and Prime Video list** is a public file from this repository, downloaded at most every six hours. Matching it to your watchlist also happens in your browser. To confirm matches, the extension loads the Letterboxd page of each candidate film, once per film (typically around a hundred pages the first time for a large watchlist).
- **Matching** happens in your browser. There's no server, no account, no analytics and no AI service involved.
- **Posters** are loaded from TMDB's image server when the report opens.

The extension asks for access to `letterboxd.com` (to read your watchlist) and to GitHub (to download the listings), and for permission to run a script in the Letterboxd tab and to store settings. Nothing else.

## How matching works

Clusterflick identifies most listings as a specific film, using the same film database (TMDB) that Letterboxd does, so most matches are exact: same title, and a release year within a year either way.

For listings that aren't an exact match there's a second, cautious pass. It's flagged **Possible match** on the page, with the reason in a tooltip:

- **Event titles with extras**, such as *Mona Lisa + Q&A with the cast*, *Preview: Heat* or *Dracula: Restored and Uncut*, when Clusterflick couldn't identify the listing.
- **Typos and garbled characters**, such as *Les Mis�rables*, when the year agrees.

It's designed to miss a match rather than show a wrong one. It will **not** catch a film listed under a different title (for instance *Dracula* for *Horror of Dracula*), because that can't be told apart from two different films with similar names without more data.

## How streaming matching works

Titles only pick the candidates: a film on your watchlist that shares a title (or original-language title) with something on Netflix or Prime Video, released within a year of it. Each candidate is then confirmed by its exact TMDB ID, read from the film's Letterboxd page. Without that step, different films with the same title and year get through, and films dated a year apart are missed. There's no fuzzy matching.

The lookup happens once per film and is saved, so only the first run takes longer. If Letterboxd can't be reached, only exact title and year matches are shown, and each card says it couldn't be confirmed.

## Good to know

- London cinemas and UK streaming only.
- Streaming catalogues change often; the tab shows when the list was last updated.
- Listings are scraped once or twice a day, so check the cinema's own site before booking or travelling. Sold-out status in particular can be out of date.
- If Letterboxd redesigns its watchlist pages, reading your watchlist may stop working until the extension is updated.

## Development

No build step: the extension is plain JavaScript modules, so the repo folder can be loaded directly.

```bash
npm test                                    # unit tests (Node 16+)
node scripts/evaluate.mjs data.json my.csv  # run the matcher on a Clusterflick data file and a Letterboxd export
python scripts/make_zip.py                  # build letterboxd-cinemas-extension.zip for sharing
```

The streaming list is built by `.github/workflows/streaming.yml`, which runs `scripts/build-streaming.mjs` every morning and publishes `streaming-gb.json` to the `data` branch. It needs a repository secret, `TMDB_API_KEY` ([free from TMDB](https://www.themoviedb.org/settings/api)). If you fork this, set your own secret and change `STREAMING_URL` in `lib/dataset.js`. GitHub pauses scheduled jobs on repositories with no activity for 60 days; re-enable it from the Actions tab.

- `lib/matching.js`: exact and fuzzy matching (pure, no network)
- `lib/listings.js`: turning Clusterflick's data into listings
- `lib/watchlist.js`: reading a watchlist from a Letterboxd page
- `lib/dataset.js`: downloading and keeping the listings
- `lib/render.js`: building the report HTML
- `lib/streaming.js`: matching your watchlist to the streaming list
- `report.js`: the report page (tabs, filters, cinema picker)

## Credits

Listings and film identification come from the open-data work of [Clusterflick](https://clusterflick.com). Streaming availability is from [JustWatch](https://www.justwatch.com), via [TMDB](https://www.themoviedb.org), which also provides the posters. This product uses the TMDB API but is not endorsed or certified by TMDB. This project isn't affiliated with Letterboxd.
