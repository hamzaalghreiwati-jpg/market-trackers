# Paper Trail

A website that shows what large institutional investors, corporate insiders and
members of Congress have disclosed buying and selling, and says plainly how old
each disclosure is. It runs on Netlify: a static site, scheduled functions that
refresh the data from free public websites that need no key, no sign-up and no
contact details (13f.info, Dataroma and the House Clerk), and Netlify Blobs as
the cache.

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
| Investors | The tracked managers, and for each one its latest 13F: top holdings, every position labelled NEW, ADDED, REDUCED, SOLD OUT or UNCHANGED against the previous quarter, concentration, and links to the filing on 13f.info and to its official page |
| Stocks | Stocks held by two or more tracked investors; each stock page has the price with its timestamp, a one-year chart, the tracked holders, recent insider trades and congressional trades |
| Insiders | Open-market purchases and sales from Form 4 in the last 30 days; sort and filter by buy or sell, size, company, role and date; cluster buying highlighted; each trade links to the official filing page |
| Congress | House trades read from the Clerk's own report PDFs with the same filters, and the official index of House filings with what was read from each |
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
   variables*). None is required: the 13F, insider and House data come from
   sites that need no key, no sign-up and no contact details, and nothing about
   you is sent to them. These are optional:

   | Variable | Needed for | Where to get it |
   | --- | --- | --- |
   | `OPENFIGI_API_KEY` | Matching securities to tickers quickly | Free at https://www.openfigi.com/api. Without it the first 13F load is slow (about 250 securities a minute). |
   | `TWELVEDATA_API_KEY` | Prices and the one-year chart | https://twelvedata.com (free Basic plan). Without it, price sections say that no feed is connected. |
   | `FMP_API_KEY` | Senate trades | https://financialmodelingprep.com. Without it the Congress page shows House trades only, read from the Clerk's own reports. |

   Keys stay on the server. Nothing in `public/` contains a key or calls a data
   provider; the page only talks to `/api/*` on its own address.

3. **Make it private.** The free price-data plans are licensed for personal
   use, not for showing prices to the public; Dataroma's terms do not allow its
   data to be republished; and federal law restricts commercial use of
   congressional disclosure reports (see
   [Data sources and their terms](#data-sources-and-their-terms)). Two ways:

   - *Inside another app of yours* (recommended if you have one with logins):
     set `TRACKER_ORIGIN` as described under [Private mode](#private-mode).
     Live data is then served only from inside that app, to the people it
     lets in.
   - *On its own*: use Netlify's own access controls for the project. Do not
     combine this with the first way; a frame cannot log in to Netlify.

4. **Load the data for the first time.** A first load reads two quarters of
   13F filings for each manager (a few requests each), about 30 days of
   insider trades (a hundred rows to a page) and the House Clerk's index, then
   the House reports one PDF at a time, newest first. Everything is requested
   about once a second, so it takes a while: the Netlify schedule does it in
   30-second slices, and the Congress page fills in over many runs. Do it in
   one go instead, either way:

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
| `NETLIFY_SITE_ID` | The project ID shown in the Netlify project's general settings |
| `NETLIFY_AUTH_TOKEN` | A personal access token from your Netlify user settings (*Applications*, *Personal access tokens*) |
| `OPENFIGI_API_KEY`, `TWELVEDATA_API_KEY`, `FMP_API_KEY` | Optional, same as on Netlify |

Until those two required secrets exist the workflow only runs the tests and
prints a notice; it does not fail. The Netlify scheduled functions need none of
this and keep the data current on their own; the workflow is there to finish
first loads and backlogs in one run and to write the status summary. GitHub can pause scheduled workflows in a
public repository that has had no activity for 60 days; it emails you first,
and one click re-enables them.

## Refresh schedule

Times are UTC; Netlify cron is always UTC. Dubai is UTC+4.

| Job | What it does | When (UTC) | Dubai time |
| --- | --- | --- | --- |
| `13f` | Checks each tracked manager's page on 13f.info for new filings, then rebuilds the quarter-over-quarter comparison | Every 10 minutes from 07:00 to 09:59 on the 10th to the 28th of February, May, August and November (the weeks around each 45-day deadline), plus Mondays 07:00 to 07:45 all year | 11:00 to 13:59; Mondays 11:00 to 11:45 |
| `form4` | Reads the last 30 days of purchases and larger sales from Dataroma. A short look back at the newest filings starts every 20 minutes during US filing hours (every 4 hours at night and at weekends), and once a day it re-reads the whole window. A read takes several runs; runs in between continue it or end at once without a request | Every 10 minutes from 00:00 to 03:59 and from 10:00 to 23:59 | 14:00 to 07:59 |
| `congress` | Refreshes the House Clerk's index of filings every 11 hours, and reads the reports' PDFs a few at a time, newest first, until the 120-day window is covered. A run with nothing new to read ends at once without a request | Every 10 minutes | Every 10 minutes |
| `prices` | Refreshes quotes for the 40 most widely held stocks, seven per run to stay inside the free plan's per-minute limit, so each quote is renewed about every 90 minutes and shows its own time. Needs a price key | Weekdays, every 15 minutes from 13:00 to 21:45 | 17:00 to 01:45 |
| Tracker workflow | Runs all four jobs with a long time limit | Daily at 10:23 | 14:23 |

13F deadlines fall 45 days after each quarter ends: about 14 February,
15 May, 14 August and 14 November, moved to the next business day when they
land on a weekend. Change any schedule in `netlify.toml`; windows and limits
(30 days of insider trades, the smallest sale collected, cluster rule, the
House window, how many stocks get a quote) are in `config/settings.json`.

To run a job by hand: `npm run refresh -- 13f` (add `--force` to ignore
"checked recently", `--local` to write to `./.data` for local preview instead
of the live site).

## Add or remove managers

The list is `config/managers.json`. Each entry is one line:

```json
{ "cik": "1067983", "label": "Berkshire Hathaway", "edgarName": "BERKSHIRE HATHAWAY INC" }
```

- **Add:** find the manager on https://13f.info (the number at the end of its
  page address is its CIK), and check its filing list contains `13F-HR`. Some
  managers file only a notice (`13F-NT`) because a parent files for them; use
  the entity that files `13F-HR`. Add a line with the CIK and the name you want
  shown. `edgarName` and `note` are optional.
- **Remove:** delete the line, or keep it and add `"enabled": false`.
- **Check:** `npm run doctor` validates the file. Commit the change; Netlify
  redeploys and the next `13f` run picks up the new list. To see it sooner run
  the Tracker workflow with jobs `13f`.

The default list has 20 managers enabled and four more switched off as
examples. Every CIK in it was checked against EDGAR on 3 December 2026. Two
entries need explaining: Pershing Square is tracked under CIK 2026053
(Pershing Square Inc.) because CIK 1336528 has filed notices since mid-2026,
and Greenlight is tracked under DME Capital Management (CIK 1489933).

## Data sources and their terms

| Source | Used for | Terms that matter |
| --- | --- | --- |
| 13f.info (`13f.info`) | 13F holdings: one page per manager (its list of filings) and the data feed behind each filing's page | Free, no sign-up. It republishes the filings that managers send to the SEC. Its `robots.txt` disallows only `/search` and `/form-d?`, which this project never requests. **No terms of use for it are recorded here** (see [Not verified](#not-verified)): read them before relying on it or sharing the site. About one request a second; the site is credited and linked on every page that shows its data. |
| Dataroma (`www.dataroma.com`) | Form 4 open-market purchases and sales, from its real-time insider pages | Free, no sign-up. Its terms of service allow small portions of its content to be used with credit and a link to the page the data came from, and forbid republishing or reselling it. This is a private dashboard for one owner, so the data is shown only to people the owner's app lets in; every page that shows it credits Dataroma and links to it. About one page a second. Purchases of any size are collected but sales only when a single line is $100,000 or more, which also keeps the volume small. |
| Clerk of the U.S. House (`disclosures-clerk.house.gov`) | The yearly index of periodic transaction reports, and the PDF of each electronic report | Public records, no key. Federal law (5 U.S.C. § 13107) makes it unlawful to use these reports for any unlawful purpose, for commercial purposes other than news reporting, to set credit ratings, or to solicit money. About one request a second. |
| OpenFIGI | Matching CUSIPs to tickers | Free. 25 requests a minute without a key, 250 with one. |
| Financial Modeling Prep (optional) | Senate trades (and a second source of House trades) | Free plan: 250 calls a day and 25 rows per chamber. Their terms require a separate licence to display or redistribute data publicly. |
| Twelve Data (optional) | Quotes and daily price history | Free Basic plan: 8 requests a minute, 800 a day, for personal use. Showing prices to the public needs a paid display licence. The site caches quotes and counts requests so the quota is not overrun. |
| SEC EDGAR (`sec.gov`) | Not read by this project | Asking SEC for data requires an identifying contact address, so nothing here fetches from it. Pages show plain links to a filing's official page on `sec.gov` so a figure can be checked against the original. |
| U.S. Senate eFD | Not used | The site asks each visitor to accept a usage agreement and has no bulk download, so it is not scraped. Senate trades appear only through the optional provider. |

Every source is asked politely: one request at a time, about one a second, an
honest `User-Agent` that names this project and nothing about its owner, and a
hard stop on a 403, a 429 or a "checking your browser" page. A refusal means
the site does not want this traffic, so the job pauses and tries again on a
later run; it never retries harder and never tries to get around the check.

This is a summary of what the providers published when the project was built.
It is not legal advice; read the current terms before sharing the site.

## What the numbers can and cannot tell you

- **13F.** A snapshot of quarter-end, filed up to 45 days later. Long positions
  in listed US securities only: no shorts, no cash, most non-US holdings and
  bonds are missing. Change labels compare share counts between two quarter-
  ends; the trades happened at dates and prices the filing does not give, so
  dollar amounts for buying and selling are estimates.
- **Stock splits.** A split changes every holder's share count without any
  trading. Splits are detected from the filings themselves (the implied price
  falls by a split ratio while several holders' share counts rise by the same
  ratio); confirmed splits restate the earlier count, unconfirmed ones are
  flagged and kept out of the buyer and seller counts. There is no outside
  share count to check them against.
- **Form 4.** Only open-market purchases (code P) and sales (code S). Grants,
  option exercises, tax withholding and gifts are left out. Purchases of any
  size are collected, but a sale only when a single line is $100,000 or more,
  so sales totals are a floor, not a full count. "Cluster buying" means three
  or more insiders of one company bought within 14 days; it describes the
  filings and nothing else.
- **Congress.** Amounts are ranges, and a report can arrive 45 days after the
  trade. House trades are read by software from each report's PDF, newest
  first, so a new install is incomplete for a while and the page says how many
  reports have been read. Scanned paper filings are listed with a link but not
  read; a report whose parsed rows do not match the asset-type markers and
  filing-status labels counted in the PDF is marked partly readable instead of
  guessed. Senate trades need the optional key.
- **Prices.** May be delayed. Every price is shown with the time it refers to.
  Without a price key the site shows none.
- **Not available from these free sources:** a company's sector, how many
  shares it has outstanding (so no "share of company"), whether an insider's
  sale was under a 10b5-1 plan, and how many shares an insider held after a
  trade. The pages leave these out instead of guessing; the sample data has
  them only to show where they would appear.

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
npm test                 unit tests (parsers, comparisons, feeds, jobs against saved copies of the source pages)
npm run check:contrast   WCAG AA check of every colour pair, light and dark
npm run sample           regenerate public/sample-data
npm run dev              local preview on http://localhost:8888
npm run doctor           check configuration without changing anything
npm run refresh -- <job> run a job: 13f, form4, congress, prices or all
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

The build environment could not reach 13f.info, Dataroma or the House Clerk
from its own shell, so the jobs have never run against the live sites. What
that leaves open:

1. **Live runs.** The parsers are tested against copies of the real pages
   (manager pages and data feeds from 13f.info, an insider page from Dataroma,
   a House index, and the text of House reports in their real layout with the
   names replaced), and the functions were bundled with Netlify's own bundler.
   No job has run end to end against the live 13f.info, Dataroma, House Clerk,
   OpenFIGI, Twelve Data or FMP services, or on Netlify itself. Expect to fix
   small things on the first real run; the status table will show them.
2. **Whether these sites accept Netlify's and GitHub's servers.** A site can
   refuse traffic from cloud addresses; 13f.info, for one, appears to sit behind Cloudflare. If
   a source answers with a 403, a 429 or a bot-check page, its job stops and
   says so on *About the data*; it does not retry harder. Then the options are
   to wait, to run the refresh from your own computer (`npm run refresh -- all`)
   or to choose another source.
3. **13f.info's terms.** They were not read when this was written (its page
   could not be fetched); only its `robots.txt` was checked. Read them before
   relying on it or sharing the site, and if they forbid automated reading,
   switch the 13F source.
4. **Dataroma's terms.** They were read once, and "small portions" is not
   defined in them. The site keeps to private use with credit and a link, and
   collects only purchases and sales of $100,000 or more per line, but the
   wording can change.
5. **House report PDFs.** The reader was written against a handful of real
   reports. Layouts that were not seen (unusual asset names, other filing
   statuses, amended reports) may exist. Counts are cross-checked inside each
   PDF, and a report that does not add up is listed as "partly readable" or
   "could not be read" with a link to the original. The PDF text library
   (`unpdf`) was run bundled without `node_modules`, the way Netlify packages
   functions, but not on Netlify itself.
6. **House Clerk index.** The address of the yearly ZIP file was confirmed on
   the Clerk's site. The XML field names inside it, and the address pattern of
   the report PDFs, are from memory; the job reports a format change instead of
   guessing if they differ.
7. **Dataroma filters.** The size filter for sales (`am=100000` with sales
   only) was taken from the page's own form and not tried against the live site.
8. **FMP.** Endpoint names and limits are from their documentation; the exact
   field names in a live response and the free plan's behaviour were not
   checked with a key.
9. **Twelve Data.** Rate limits are from their pricing page. Symbol spelling
   for share classes (for example BRK.B) and error codes were not checked with
   a key. Their full licence agreement was not reviewed line by line.
10. **OpenFIGI.** The shape of a "no match" answer was not checked.
11. **Greenlight.** The filing lists confirm what each entity files; that DME
    Capital Management is Greenlight's current filer rests on general
    knowledge.
12. **Netlify details.** Menu names and credit prices change. The 30-second
    limit for scheduled functions and the UTC schedule are from Netlify's
    documentation.
13. **Deadlines** ignore US public holidays (weekends are handled), so a
    displayed deadline can be one business day early.
