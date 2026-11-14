# Name Picker

A web app for choosing a baby name: swipe through names once, then put the ones
you kept head to head until one wins. Built for a daughter's name shortlist,
drawing on girls' name records from 22 countries and stamping each name with the
surname you choose.

**Live link:** <https://htmlpreview.github.io/?https://gist.githubusercontent.com/nhunt93/5692369f7d788c6bea03d039a126ee8e/raw/index.html>

That is the single-file build served out of a secret GitHub gist through
htmlpreview. Fine for a phone, unlisted, no account needed. Open
`index.html` locally too — no build step, no server, no network calls; the data
ships in `data/names.js` and progress lives in the browser.

```sh
open index.html            # macOS
xdg-open index.html        # Linux
# or, to serve it over http instead:
python3 -m http.server 8811
```

## The flow

1. **Boy or girl** - girl, boy or both; this picks which name lists load.
2. **Last name** - typed once, shown after every name on every screen.
3. **Countries and your own names** - 30 chips, 22 with data; type in any name
   you already love and it leads the deck with the rest behind it. Deck size
   defaults to 150, with 400 or everything available.
4. **First pass** - one name at a time, swipe right to keep it, left to bin it.
   Drag the card with a finger (a Yes/No stamp fades in as you pull) or use the
   two round buttons. `<-` and `->` work too, `U` undoes the last swipe. The deck
   is shuffled so the good names are not all at the front.
5. **Head to head** - the kept names go into knockout rounds of four, dropping to
   two in the last rounds, until one is left. That order becomes your ranking.

At the end of 150 names the app stops and asks: keep swiping (another 150 from
the same pool) or go to the head-to-head with what you have. Somebody who has
been through hundreds of names is invested; the deck is a resting point, not a
ceiling.

Swiping 400 names is 400 taps; the head-to-head then costs about 50 picks for
100 kept names. That is why the deck size matters - the app shows the swipe count
next to each option rather than deciding for you.

Ranking inside the head-to-head uses Elo (start 1500, K=16) as the tie-break,
with "how far a name got" as the primary sort. Elo alone cannot rank hundreds of
names from tens of comparisons; rounds survived cannot order names beaten in the
same round. Together they give a sensible order and a clear winner.

Progress, saved lists and preferences are all client-side. Nothing is uploaded.

## Data

`scripts/build_data.py` rebuilds `data/names.js`. Cached downloads live in
`scripts/cache/`. One ordered list per country; the browser merges them into a
single name index on load.

**Recent birth records** (the good stuff):

| Country | Source | Window |
| --- | --- | --- |
| Ireland | CSO PxStat VSA60, girls' names with 3+ occurrences, summed by year | 2016-2025 |
| Germany | Berlin, Cologne, Leipzig and Munich birth registries (`DerTee/prenames-germany`) | 2012-2021 |
| United States | SSA national baby names, mean rank with a penalty for missing years | 2020-2025 |
| Australia | NSW Registry of Births, Deaths and Marriages, counts summed | 2015-2025 |

**Population frequency** (all ages, so they lean a generation older):
United Kingdom, Switzerland, Norway, Denmark, Netherlands, Sweden, Austria,
Belgium, Finland, France, Italy, Spain, Slovenia, Czech Republic, Lithuania,
Israel, Japan, South Korea - via the `KarlAmort/firstname-database`, which
publishes per-country frequency buckets. Bucket -3 is the most common; names
within a bucket are alphabetical, so the cut-off inside a bucket is arbitrary.

Both sexes are covered: **22 countries, 31,106 list entries** across the two
lists. Girls' Ireland/Germany/US is 3,000 entries before dedupe; boys' Ireland
alone is 2,095 unique names across the three default countries. Ireland, Germany
and the United States are selected by default, and girls is the default first
question.

**No public list found** for Singapore, Canada, Puerto Rico, Taiwan, Qatar, the
United Arab Emirates, Saudi Arabia or New Zealand. They appear in the picker
greyed out with `none` rather than being quietly filled with a neighbouring
country's names.

Caveats worth knowing:

- The German figures come from four city registries, not a national count.
- Australia is NSW only; the other states publish separately.
- Ireland's table only lists names with three or more occurrences in a year.
- Spelling variants (Sophie / Sophia / Sofia) are separate names on purpose.

## Surname

Step 2 of the setup screen is a text field, defaulting to `Hunt`, kept in
settings and localStorage. Empty it for first names only. The surname shows in
a smaller muted style so the first name still leads, and it flows through the
cards, the result list, the share image and the CSV.

The CSV carries `first_name`, `surname`, `full_name` and one rank column per
selected country. History and leaderboard store first names only, so changing
the surname never invalidates old runs.

## Sharing

"Share image" renders a 1080x1350 PNG on a canvas: top ten with the surname,
the date, the pool size and pick count, and how each name moved against the
previous ranking (green triangle up, red triangle down, `=` unchanged, `NEW` if
it was not in the previous top fifty).

- On a phone it goes through `navigator.share`, so it lands straight in
  Messages, WhatsApp or the camera roll.
- Where the Web Share API is missing (desktop), it opens a preview with a real
  `<a download>` link. That is deliberate: a scripted `a.click()` download is
  blocked on the htmlpreview origin, a click the user actually makes is not.
- Reachable from the result screen as soon as a run finishes, and from the
  leaderboard for the latest run or any individual past run.

Movement is stored, not recomputed: each history record keeps `prevTop`, the
previous run's top fifty, captured when the run was first recorded. A reassess
updates that run's own row but keeps its original `prevTop`, so the comparison
stays against the run before it.

## Leaderboard

Every finished run is appended to `namepicker:history:v1` (a summary: date,
pool size, winner, top 20 names). A reassess updates that same run's row rather
than adding a new one.

The leaderboard folds all of it into one table: 20 points for first place down
to 1 for twentieth, summed across runs, sorted by wins first. "Previous runs"
lists each run with its date, pool size and top three, with an Open button while
that run is still in the saved lists.

## Your own names

Typed on the countries step, stored in `settings.custom` and re-added to the
index on every load. They have no country rank, so they show no badge, and they
lead the deck ahead of the shuffled data. A name that is already in the pool is
rejected with "already in the list" rather than being duplicated.

## Dark mode

`prefers-color-scheme: dark` swaps a full token set (backgrounds, ink, borders,
shadow), not just a filter. The share image stays light on purpose - it is a
picture to send to people, not a screen.

## Phones and laptops

Mobile-first, then widened:

- **Phones** - 2x4 card grid, 56px country chips in two columns with the long
  names shortened (USA, UK, Czechia) so nothing wraps, tap targets 42px or more,
  safe-area padding for notched phones, and a `max-height: 700px` query so eight
  cards still fit a 360x640 screen.
- **Laptops** - 980px shell, four cards across, setup splits into two columns
  (pool size beside cards-per-comparison) and the picking screen fills the window
  instead of hugging the top.
- Verified at 320, 360, 390, 430 and 1280 wide: no horizontal scroll, no name
  overflowing its card, all chips the same height.

## Hosting

`scripts/build_single.py` inlines the CSS, JS and name data into one
`dist/index.html` (213 KB). Publishing is two commands:

```sh
python3 scripts/build_single.py
gh gist create dist/index.html --desc "Name Picker"
```

then the link is
`https://htmlpreview.github.io/?https://gist.githubusercontent.com/nhunt93/<gist id>/raw/index.html`.

To update the existing link without changing it, patch the gist through the API:

```sh
python3 -c "import json;print(json.dumps({'files':{'index.html':{'content':open('dist/index.html').read()}}}))" > /tmp/gist.json
gh api -X PATCH /gists/<gist id> --input /tmp/gist.json --jq '.updated_at'
```

htmlpreview and phone browsers cache the raw file, so after an in-place update
check a string only the new build has before trusting what you see.

## Files

- `index.html` — the whole UI shell
- `styles.css` — design, mobile-first
- `app.js` — state, cull/reassess engine, results, export
- `data/names.js` — generated name table (`window.NAME_DATA`)
- `scripts/build_data.py` — data pipeline

## Testing notes

The engine has no test suite; it was exercised end to end in a headless
browser: a full 2,059-name run (299 picks), reassess of the top 20 and the top
6, undo, saved-list reload and a page reload mid-run. Re-run by opening the app
and clicking, or drive it over CDP with the same selectors
(`#size-options .opt`, `#group-options .opt`, `.card`, `#btn-reassess`).
