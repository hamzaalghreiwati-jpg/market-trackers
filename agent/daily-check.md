# Daily tracker check

Checklist for the daily agent that keeps Paper Trail's data current. The
GitHub Actions workflow `Tracker` does the refreshing; this check makes sure it
is working and deals with what a script cannot.

Read `AGENTS.md` first. Its rules apply to everything below.

## 1. Read the state

- Latest status summary: the file `STATUS.md` (and `status.json`) on the
  `tracker-status` branch.
- Recent runs of the `Tracker` workflow (`.github/workflows/tracker.yml`):
  conclusion and time of the last five runs.

If there is no `tracker-status` branch, or the last run carries the notice
"Tracker not connected yet", the repository secrets have not been added. Only
the owner can add secrets. So that this is reported once and not every day:
look for an open issue titled "Connect the tracker". If there is none, open it
with the steps from the README and tell the owner. If it exists, stop without
a message. Close the issue once the tracker is connected.

## 2. Decide whether anything needs doing

Nothing needs doing when the summary says `Overall: OK` and the last scheduled
run succeeded within the past 36 hours. Finish without notifying anyone,
except on Mondays, when a short summary goes to the owner: the 13F quarter and
how many tracked managers have filed, the newest Form 4 filing date, the newest
congressional disclosure, and whether prices are connected.

Otherwise work through what the summary lists under "Needs attention":

| What it says | What to do |
| --- | --- |
| A job is failing | Open the failed run's log. If a source changed its format, fix the parser on a branch, add a test fixture showing the new shape, and open a pull request. If it is a missing or rejected key, tell the owner which variable; do not try other keys. |
| A source refused or throttled requests (a 403, a 429 or a bot-check page from 13f.info, Dataroma or the House Clerk) | Do not retry, do not raise the request rate and do not try to get around the check. Check the run log for the status code and which source it was, and tell the owner. The job pauses by itself and tries again on a later run. |
| A job is late | Check whether the workflow has been disabled (GitHub pauses scheduled workflows after 60 days without repository activity) or is being skipped. Tell the owner how to re-enable it. |
| Congress status says House reports "could not be read" or "layout may have changed" | The reader for the Clerk's report PDFs (`src/congress/providers/house-ptr.mjs`) stopped matching the layout. Save the text of one unreadable report as a fixture, fix the parser on a branch, add a test, and open a pull request. Bump `PTR_PARSER_VERSION` so reports read by the old parser are read again. |
| A manager filed a 13F notice, or has nothing on file | Look the manager up on 13f.info (its page has the filing list and the form type of each filing). If it now reports through a different filer, propose the new CIK in a pull request that edits `config/managers.json`, with the page that shows it. Never guess a CIK. |
| Managers missing after the filing deadline | Check 13f.info for a late filing or a notice. Report what you find; a manager that stopped filing is the owner's call to remove. |

## 3. After a quarterly deadline

In the week after 14 February, 15 May, 14 August and 14 November, confirm that
the dashboard quarter moved forward and that most tracked managers are on it.

## 4. Report

Tell the owner only when something needs their attention, when you opened or
updated a pull request or an issue, or for the Monday summary. Say what is
wrong, what you did, and what only they can do, in a few lines. Before opening
a pull request or an issue, look for an open one about the same problem and add
to it. Never merge your own pull request, never push to `main`, and never
enter or request secrets.
