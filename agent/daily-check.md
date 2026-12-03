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

If there is no `tracker-status` branch, or the last run says the tracker is not
connected, the repository secrets have not been added yet. Report that once,
briefly, and stop. Only the owner can add secrets.

## 2. Decide whether anything needs doing

Nothing needs doing when the summary says `Overall: OK` and the last scheduled
run succeeded within the past 36 hours. Finish without notifying anyone.

Otherwise work through what the summary lists under "Needs attention":

| What it says | What to do |
| --- | --- |
| A job is failing | Open the failed run's log. If a source changed its format, fix the parser on a branch, add a test fixture showing the new shape, and open a pull request. If it is a missing or rejected key, tell the owner which variable; do not try other keys. |
| SEC refused or throttled requests | Do not retry and do not raise the request rate. Check the run log for the status code and tell the owner. A 403 usually means the `SEC_USER_AGENT` value needs a real contact email. |
| A job is late | Check whether the workflow has been disabled (GitHub pauses scheduled workflows after 60 days without repository activity) or is being skipped. Tell the owner how to re-enable it. |
| A manager filed a 13F notice, or has nothing on file | Look the manager up on EDGAR. If it now reports through a different filer, propose the new CIK in a pull request that edits `config/managers.json`, with the EDGAR page that shows it. Never guess a CIK. |
| Managers missing after the filing deadline | Check EDGAR for a late filing or a notice. Report what you find; a manager that stopped filing is the owner's call to remove. |

## 3. After a quarterly deadline

In the week after 14 February, 15 May, 14 August and 14 November, confirm that
the dashboard quarter moved forward and that most tracked managers are on it.

## 4. Report

Tell the owner only when something needs their attention or when you opened a
pull request. Say what is wrong, what you did, and what only they can do, in a
few lines. Never merge your own pull request, never push to `main`, and never
enter or request secrets.
