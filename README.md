# Paper Trail

A website that shows what large institutional investors, corporate insiders and
members of Congress have disclosed buying and selling, and says plainly how old
each disclosure is. It runs on Netlify: a static site, scheduled functions that
refresh the data from SEC EDGAR, and Netlify Blobs as the cache.

For research and education only. Not financial advice. The site describes
filings; it makes no recommendations and no predictions.

- [What is in it](#what-is-in-it)
- [Look at it first (sample data, no keys)](#look-at-it-first-sample-data-no-keys)
- [Put it on Netlify](#put-it-on-netlify)
- [Private mode](#private-mode)
- [Keep it up to date: the tracker](#keep-it-up-to-date-the-tracker)
- [Refresh schedule](#refresh-schedule)
- [Add or remove managers](#add-or-remove-managers)
- [Data sources and their terms](#data-sources-and-their-terms)
- [What the numbers can and cannot tell you](#what-the-numbers-can-and-cannot-tell-you)
- [Running costs](#running-costs)
- [Working on the code](#working-on-the-code)
- [Not verified](#not-verified)

## What is in it

| Page | What it shows |
| --- | --- |
| Dashboard | How current each data set is, most bought, most sold, largest new positions, stocks held by the most investors, insider cluster buying, latest congressional trades |
| Investors | The tracked managers, and for each one its latest 13F: top holdings, every position labelled NEW, ADDED, REDUCED, SOLD OUT or UNCHANGED against the previous quarter, concentration, sectors, and a link to the filing on EDGAR |
| Stocks | Stocks held by two or more tracked investors; each stock page has the price with its timestamp, a one-year chart, the tracked holders, recent insider trades and congressional trades |
| Insiders | Open-market purchases and sales from Form 4 in the last 30 days; sort and filter by buy or sell, size, company, role, sector and date; cluster buying highlighted |
| Congress | Disclosed trades with the same filters, and the official index of House filings |
| About the data | Sources, limits, refresh status of every job, and a glossary |

Every section shows the period its data describes, when it was filed and when
it was last updated. The three disclaimers are in the footer of every page.

## Look at it first (sample data, no keys)

You need [Node.js](https://nodejs.org) 22 or newer.

```
npm install
npm run dev
```

Open http://localhost:8888. Until live data exists the site shows generated
sample data with a banner saying so. Sample companies are called "Example ..."
with tickers starting `EX`, and sample people are numbered; the investor names
are the real default list, but their sample portfolios are invented.

## Put it on Netlify

1. **Create the project.** In Netlify choose *Add new project*, *Import an
   existing project*, pick this repository and accept the settings it reads
   from `netlify.toml` (publish directory `public`, functions in
   `netlify/functions`). The first deploy already works and shows sample data.

2. **Set the environment variables** (project configuration, *Environment
   variables*). Only the first one is required.

   | Variable | Needed for | Where to get it |
   | --- | --- | --- |
   | `SEC_USER_AGENT` | Everything from SEC. Required. | You write it: your name or company and an email address you read, for example `Jane Doe jane@yourdomain.com`. SEC asks every automated client to identify itself this way. |
   | `OPENFIGI_API_KEY` | Matching securities to tickers quickly | Free at https://www.openfigi.com/api. Without it the first 13F load is slow (about 250 securities a minute). |
   | `TWELVEDATA_API_KEY` | Prices and the one-year chart | https://twelvedata.com (free Basic plan). Without it, price sections say that no feed is connected. |
   | `FMP_API_KEY` | Trade-level congressional data, including the Senate | https://financialmodelingprep.com. Without it the Congress page lists the official House filings only. |

   Keys stay on the server. Nothing in `public/` contains a key or calls a data
   provider; the page only talks to `/api/*` on its own address.

3. **Make it private.** The free price-data plans are licensed for personal
   use, not for showing prices to the public, and federal law restricts
   commercial use of congressional disclosure reports (see
   [Data sources and their terms](#data-sources-and-their-terms)). Two ways:

   - *Inside another app of yours* (recommended if you have one with logins):
     set `TRACKER_ORIGIN` as described under [Private mode](#private-mode).
     Live data is then served only from inside that app, to the people it
     lets in.
   - *On its own*: use Netlify's own access controls for the project. Do not
     combine this with the first way; a frame cannot log in to Netlify.

4. **Load the data for the first time.** A first load reads about 30 days of
   Form 4 filings (roughly 25,000 requests, an hour and a half at the polite
   rate used here) and two quarters of 13F filings for each manager. The
   Netlify schedule would get there in 30-second slices over several days.
   Do it in one go instead, either way:

   - From GitHub: set up the tracker (next section), then run the *Tracker*
     workflow by hand with *minutes* set to `100`.
   - From your own machine: copy `.env.example` to `.env`, fill it in
     (including `NETLIFY_SITE_ID` and `NETLIFY_AUTH_TOKEN`, described below),
     then run `npm run doctor` and `npm run refresh -- all --budget=6000`.

5. **Check it.** Open *About the data* on the site. The refresh status table
   shows, for every job, when it last completed and whether it is failing.
   The sample banner disappears as soon as one job has run.

## Private mode

Paper Trail can live inside another app that already has logins, as one of its
sections, and show its data to nobody else. That app is called the tracker app
here. It decides who may see the section; Paper Trail only checks that a
visitor was let in by it.

Set one environment variable on the Paper Trail project in Netlify. It is an
address, not a secret, and nothing about the tracker app or its people is
stored in this repository:

| Variable | Value |
| --- | --- |
| `TRACKER_ORIGIN` | The address of the tracker app, for example `https://<name>.netlify.app` |

With it set:

- `/api/data/*` and `/api/price` answer only requests that carry a pass the
  tracker app has confirmed. Responses are never kept in a shared cache.
- Opened directly, the site shows a short "this site is private" page and
  nothing else: no live data, no sample data, and no hint of where the tracker
  app is. (A page shown in a frame tells the server which address is framing
  it and is answered yes or no; the tracker app's address is never sent out.)
- If the variable is malformed, or the tracker app cannot be asked, the site
  serves nothing rather than everything.

What the tracker app has to do:

1. Show the site in a frame at `/?embed=1&theme=light|dark`, only to the people
   who should see it. The frame and the app talk with five messages, each
   checked against the other side's address: the page asks `pt-token-request`
   and reports `pt-route`; the app answers `pt-token` and may send `pt-go` and
   `pt-theme`.
2. When the page asks, make a pass for the signed-in person (if they are
   allowed) and send it in `pt-token`; send an empty one to say no. A pass is
   a long random string, 32 to 256 characters of letters, digits, `-` and `_`,
   that lasts a few minutes. It must not be the person's sign-in or anything
   derived from it. A request marked `again: true` means the pass the page
   holds was refused, so make a new one.
3. Answer Paper Trail's server when it asks whether a pass is real:
   `POST <TRACKER_ORIGIN>/api/stock-pass` with `{ "pass": "…" }` returns
   `200 { "ok": true, "exp": <end time in milliseconds> }` for a pass it made
   that is still valid, and any other answer otherwise.

Paper Trail trusts a confirmed pass for up to five minutes, never past its
`exp`. It never sees who the person is.

Keep the Netlify project itself public (no Netlify password or team-only
setting): the frame could not load it otherwise, and the data is already
closed by the check above.

Because this repository is public, anyone can open a pull request against it.
In the Netlify project, leave deploy previews for pull requests from people
outside the project on "require approval" (the default), or turn deploy
previews off, so that nobody else's code runs with your settings and keys.

To try it on one machine, run `npm run dev` with `TRACKER_ORIGIN` set to
`http://localhost:<port>` and a stand-in app on that port that frames the site
and answers the pass check.

## Keep it up to date: the tracker

Three things keep the data current, and they back each other up:

- **Netlify scheduled functions** refresh on the schedule below. Netlify stops
  a scheduled function after 30 seconds, so each run does a slice of work,
  saves its place in Netlify Blobs and lets the next run continue.
- **The `Tracker` workflow in GitHub Actions** (`.github/workflows/tracker.yml`)
  runs every day at 10:23 UTC with a long time limit, so backlogs and first
  loads finish in one run. It also runs the tests on every pull request. A
  lease in the site's storage stops it and Netlify from working on the same job
  at the same time. After each run it writes a short summary to the
  `tracker-status` branch (`STATUS.md`), never to `main`.
- **A daily Claude agent** reads that summary and the workflow history and
  follows the checklist in `agent/daily-check.md`: it stays quiet when all is
  well, proposes fixes as pull requests when a source changes its format, and
  tells you when something needs you (a key, a manager that changed its filer).

To connect the workflow, add these repository secrets in GitHub (*Settings*,
*Secrets and variables*, *Actions*):

| Secret | Value |
| --- | --- |
| `SEC_USER_AGENT` | Same value as on Netlify |
| `NETLIFY_SITE_ID` | The project ID shown in the Netlify project's general settings |
| `NETLIFY_AUTH_TOKEN` | A personal access token from your Netlify user settings (*Applications*, *Personal access tokens*) |
| `OPENFIGI_API_KEY`, `TWELVEDATA_API_KEY`, `FMP_API_KEY` | Optional, same as on Netlify |

Until those three required secrets exist the workflow only runs the tests and
prints a notice; it does not fail. GitHub can pause scheduled workflows in a
public repository that has had no activity for 60 days; it emails you first,
and one click re-enables them.

## Refresh schedule

Times are UTC; Netlify cron is always UTC. Dubai is UTC+4.

| Job | What it does | When (UTC) | Dubai time |
| --- | --- | --- | --- |
| `13f` | Checks each tracked manager for new 13F filings, then rebuilds the quarter-over-quarter comparison | Every 10 minutes from 07:00 to 09:59 on the 10th to the 28th of February, May, August and November (the weeks around each 45-day deadline), plus Mondays 07:00 to 07:45 all year | 11:00 to 13:59; Mondays 11:00 to 11:45 |
| `form4` | Reads the previous business day's Form 4 filings from EDGAR's daily index | Tuesday to Saturday, every 10 minutes from 09:00 to 13:50 | 13:00 to 17:50 |
| `enrich` | Looks up tickers, sectors and share counts for the stocks in the filings | Daily, every 10 minutes from 05:00 to 06:50 | 09:00 to 10:50 |
| `congress` | Reads congressional disclosures | Every 4 hours, at 7 minutes past | Every 4 hours |
| `prices` | Refreshes quotes for the 40 most widely held stocks, seven per run to stay inside the free plan's per-minute limit, so each quote is renewed about every 90 minutes and shows its own time | Weekdays, every 15 minutes from 13:00 to 21:45 | 17:00 to 01:45 |
| Tracker workflow | Runs all five jobs with a long time limit | Daily at 10:23 | 14:23 |

13F deadlines fall 45 days after each quarter ends: about 14 February,
15 May, 14 August and 14 November, moved to the next business day when they
land on a weekend. Change any schedule in `netlify.toml`; windows and limits
(30 days of Form 4, cluster rule, how many stocks get a quote) are in
`config/settings.json`.

To run a job by hand: `npm run refresh -- 13f` (add `--force` to ignore
"checked recently", `--local` to write to `./.data` for local preview instead
of the live site).

## Add or remove managers

The list is `config/managers.json`. Each entry is one line:

```json
{ "cik": "1067983", "label": "Berkshire Hathaway", "edgarName": "BERKSHIRE HATHAWAY INC" }
```

- **Add:** look the manager up at https://www.sec.gov/search-filings/cik-lookup,
  copy its CIK number, and check its filing list contains `13F-HR`. Some
  managers file only a notice (`13F-NT`) because a parent files for them; use
  the entity that files `13F-HR`. Add a line with the CIK and the name you want
  shown. `edgarName` and `note` are optional.
- **Remove:** delete the line, or keep it and add `"enabled": false`.
- **Check:** `npm run doctor` validates the file. Commit the change; Netlify
  redeploys and the next `13f` run picks up the new list. To see it sooner run
  the Tracker workflow with jobs `13f enrich`.

The default list has 20 managers enabled and four more switched off as
examples. Every CIK in it was checked against EDGAR on 3 December 2026. Two
entries need explaining: Pershing Square is tracked under CIK 2026053
(Pershing Square Inc.) because CIK 1336528 has filed notices since mid-2026,
and Greenlight is tracked under DME Capital Management (CIK 1489933).

## Data sources and their terms

| Source | Used for | Terms that matter |
| --- | --- | --- |
| SEC EDGAR (`data.sec.gov`, `www.sec.gov`) | 13F holdings, Form 4 trades, tickers, industry codes, share counts | Public data. SEC's fair-access policy: identify yourself with a `User-Agent` that includes a contact email, and stay at or below 10 requests a second. This project sends 5 a second and stops on a 403 or 429 instead of retrying harder. |
| OpenFIGI | Matching CUSIPs to tickers | Free. 25 requests a minute without a key, 250 with one. |
| Clerk of the U.S. House (`disclosures-clerk.house.gov`) | Official index of periodic transaction reports | Public records. Federal law (5 U.S.C. § 13107) makes it unlawful to use these reports for any unlawful purpose, for commercial purposes other than news reporting, to set credit ratings, or to solicit money. |
| Financial Modeling Prep (optional) | Trade-level congressional data, House and Senate | Free plan: 250 calls a day and a short list of the latest trades. Their terms require a separate licence to display or redistribute data publicly. |
| Twelve Data (optional) | Quotes and daily price history | Free Basic plan: 8 requests a minute, 800 a day, for personal use. Showing prices to the public needs a paid display licence. The site caches quotes and counts requests so the quota is not overrun. |
| U.S. Senate eFD | Not used | The site asks each visitor to accept a usage agreement and has no bulk download, so it is not scraped. Senate trades appear only through the optional provider. |

This is a summary of what the providers published when the project was built.
It is not legal advice; read the current terms before sharing the site.

## What the numbers can and cannot tell you

- **13F.** A snapshot of quarter-end, filed up to 45 days later. Long positions
  in listed US securities only: no shorts, no cash, most non-US holdings and
  bonds are missing. Change labels compare share counts between two quarter-
  ends; the trades happened at dates and prices the filing does not give, so
  dollar amounts for buying and selling are estimates.
- **Stock splits.** A split changes every holder's share count without any
  trading. Splits are detected from the filings and confirmed against the
  company's own reported share count where possible; confirmed splits restate
  the earlier count, unconfirmed ones are flagged and kept out of the buyer and
  seller counts.
- **Form 4.** Only open-market purchases (code P) and sales (code S). Grants,
  option exercises, tax withholding and gifts are left out. "Cluster buying"
  means three or more insiders of one company bought within 14 days; it
  describes the filings and nothing else.
- **Congress.** Amounts are ranges, and a report can arrive 45 days after the
  trade.
- **Prices.** May be delayed. Every price is shown with the time it refers to.
- **Sectors** come from SIC industry codes and are coarser than index sectors.

## Running costs

- Refreshed data lives in Netlify Blobs and is never committed, so a refresh
  does not trigger a deploy. Deploys happen only when the code or the manager
  list changes.
- On Netlify's credit-based free plan, the scheduled functions use a few dozen
  credits a month and each production deploy costs credits too. Running out
  pauses the account's projects until the next month, so avoid needless
  commits to `main`.
- GitHub Actions is free for public repositories; a private repository uses
  about 10 minutes of its monthly allowance per daily run.
- The optional data keys all have free plans that cover this site's volume.

## Working on the code

```
npm test                 unit tests (parsers, comparisons, feeds, jobs against a fake EDGAR)
npm run check:contrast   WCAG AA check of every colour pair, light and dark
npm run sample           regenerate public/sample-data
npm run dev              local preview on http://localhost:8888
npm run doctor           check configuration without changing anything
npm run refresh -- <job> run a job: 13f, form4, enrich, congress, prices or all
```

`npm run refresh -- all --local` followed by `npm run dev` gives a local site
with real data in `./.data`.

| Path | What |
| --- | --- |
| `public/` | The website: plain HTML, CSS and JavaScript modules, no build step |
| `netlify/functions/` | Scheduled refresh functions, `/api/data/*` and `/api/price` |
| `src/` | Refresh jobs and parsers |
| `config/` | Managers and settings |
| `scripts/` | Command-line tools |
| `test/` | Tests and fixtures |
| `agent/`, `AGENTS.md` | The daily agent's checklist and the rules for changing this project |

There is no front-end framework and no bundler. The page reads JSON documents
from `/api/data/*`; if that API is missing or has no data yet it falls back to
the bundled sample files and says so.

**Earlier pages.** The earlier Hamze Markets pages (`index.html`, `gold.html`,
`oil.html`, `stocks.html`, `portfolio.html` and `markets.html`) were removed
from the top of the repository in December 2026. They are not lost: commit
`9195cd2` is the last one that has them, and
`git checkout 9195cd2 -- index.html gold.html oil.html stocks.html portfolio.html markets.html`
puts them back. `_config.yml` keeps the repository's files out of the GitHub
Pages build, so nothing is published from here.

## Not verified

The build environment could reach SEC only through a read-only fetch tool and
could not run the jobs against live services. What that leaves open:

1. **Live runs.** The parsers are tested against fixtures shaped like real
   EDGAR documents, and the functions were bundled and loaded with Netlify's
   own bundler, but no job has run end to end against the live SEC, OpenFIGI,
   Twelve Data, FMP or House Clerk services, or on Netlify itself. Expect to
   fix small things on the first real run; the status table will show them.
2. **EDGAR daily index.** `form.YYYYMMDD.idx` was confirmed to exist for a
   recent day. The `master.YYYYMMDD.idx` file the job tries first could not be
   fetched from here; the job falls back to the form index.
3. **House Clerk index.** The address of the yearly ZIP file was confirmed on
   the Clerk's site. The XML field names inside it, and the address pattern of
   the report PDFs, are from memory; the job reports a format change instead of
   guessing if they differ.
4. **FMP.** Endpoint names and limits are from their documentation; the exact
   field names in a live response and the free plan's behaviour were not
   checked with a key.
5. **Twelve Data.** Rate limits are from their pricing page. Symbol spelling
   for share classes (for example BRK.B) and error codes were not checked with
   a key. Their full licence agreement was not reviewed line by line.
6. **OpenFIGI.** The shape of a "no match" answer was not checked.
7. **SEC from GitHub.** Whether GitHub's hosted runners are allowed through to
   SEC is unknown. If SEC refuses them, the Netlify functions still do the work
   and the status summary says so.
8. **Greenlight.** EDGAR confirms what each entity files; that DME Capital
   Management is Greenlight's current filer rests on general knowledge.
9. **Netlify details.** Menu names and credit prices change. The 30-second
   limit for scheduled functions and the UTC schedule are from Netlify's
   documentation.
10. **Deadlines** ignore US public holidays (weekends are handled), so a
    displayed deadline can be one business day early.
11. **Share counts** come from one company-wide figure on EDGAR; companies
    with several share classes often have none, and their "share of company"
    is left blank.
