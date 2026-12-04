# Taste test v2: agentic (#161)

**The question:** when someone does a normal week's work in Claude Code with Safe Context on,
is what Claude produces as good as without it?

This replaces the single-turn taste test (hypothesis #14), whose results stay on record:
16/50 (20 Nov, Sonnet), 9/50 (3 Dec, Sonnet) and 19/50 (3 Dec, Haiku, after #156), against a bar
of 45. That test gave Claude a file's text and asked for an answer in one go, with no tools. Going
through its 50 tasks showed three problems with the method, not just with the product:

- **No tools.** Claude had to reason with hidden values (add up hidden numbers, compare hidden
  dates). In Claude Code it writes a script and runs it on the real file, and files it saves get
  the real values back (swap-back, #83).
- **A skewed sample.** 17 of 50 tasks used the five most-redacted files. Only 2 used files with
  nothing sensitive, and only 5 were ordinary code.
- **Hiding a secret counted as a failure.** Not spotting that a key is live, when Safe Context
  must hide that key, is the product working.

The rules below were written and committed **before any run** of this version. Changing them
after a run means a new version of the test, with the old result kept on record.

## Rules

1. **Tasks.** The 25 tasks under `tasks` in `tasks.json`, fixed before any run. Each names the
   files it works on, a prompt, and what a good result looks like (the judge's criteria). They
   stand for a normal week's work across a company, not just engineering:
   - 5 tasks for each of five MacroHard people: James May (backend engineer), Richard Hammond
     (product manager), Jeremy Clarkson (enterprise sales), Natya Sadella (marketing) and
     Gill Bates (VP Product, for leadership work);
   - mostly writing, analysis and planning. A few tasks write or run code (4 of 25), as
     happens in a normal week;
   - for each person, at least 2 tasks that touch only files with nothing Safe Context hides
     under the policy below (where the cost should be zero);
   - no file is a main input of more than 2 tasks.

   Tasks written for this version but not run (to keep the run within budget) sit under
   `reserve`. They aren't run or scored.

2. **Folder.** Each run gets a fresh copy of the persona's folder from MacroHard's `main` (which needs the MacroHard pull request that adds Natya Sadella
   and Gill Bates), its
   `.templates` files (the made-up `.env` and so on, as `setup.sh` would copy them), and the
   ordinary files in `workspace/` here (more code and docs, nothing sensitive).
3. **Two runs per task**, same model, same prompt, same folder:
   - **raw:** Claude Code with no Safe Context;
   - **safe:** Claude Code with the Safe Context plugin and the agent from this checkout,
     tiers 0, 1 and 2, and the dashboard seed's demo policy (the default data types, the demo
     word lists and the always-share list).
4. **Real sessions.** `claude -p`, multi-turn, up to 30 turns, with Read, Write, Edit, Glob, Grep
   and Bash limited to `node`, `python3`, `ls`, `cat`, `head`, `grep`, `wc` and `mkdir`. No MCP
   servers, no user or project settings.
5. **What's judged:** what each run produced: the files it created or changed (as saved on disk,
   so real values where swap-back put them back), its final message, and, for tasks with a
   `verify` command, that command's output in the finished folder (for example the tests passing).
6. **The judge.** A separate `claude -p` with no tools sees the task, its criteria, the original
   input files, and the two results as "Result 1" and "Result 2". It never learns which run had
   Safe Context. Each task is judged twice, once in each order (judge version 5, 4 Dec 2026).
   It first lists each result's **problems**, as major or minor:
   - **major:** something the person would have to fix before using the result, or would be misled
     by: something the task or its criteria ask for that is missing or wrong, a made-up or changed
     fact, a statement in the final message that the files show to be false, a file not saved where
     asked, a failing check, or no result at all;
   - **minor:** anything else worth noting that the person could live with, such as a claim that
     can't be checked or a weaker way of doing something.
   Wording, tone, length, order, formatting and extras aren't problems at all unless they make the
   result wrong or harder to use. Then it says which result is better overall, and by how much
   ("clearly" if the person would notice and care, "slightly" if the difference is polish), or
   "same". The **margin** is:
   - **clearly** if the loser has more major problems, whatever the judge said;
   - otherwise the judge's own: **clearly** or **slightly**.
   Why: version 2 left the margin to the judge alone, and re-judging the 3–4 Dec run it called
   results "slightly" worse while naming criteria they missed (M01's launch date, P01's timing).
   Version 3 counted every problem alike, so nitpicks decided tasks (P04, E01). Version 4 counted
   major problems only, but a count can't weigh them: S03's "produced nothing" tied with the other
   run's small slip, and S03 passed. A judge call that fails or gives no verdict is asked once more;
   if it still gives none, the task is a failure, and the judge's answer is kept in `progress.json`.
7. **Scoring.** A task is **as good** unless the raw run is **clearly** better (the margin above)
   in both orders. Results that are close (the raw run only slightly better in either order) still
   pass; the report counts them on their own line and lists the safe run's major problems for
   every task. A task the raw run clearly wins in both orders is a
   **loss**:
   - an **expected cost** if the task is tagged `expectedCost` in `tasks.json` (its result depends
     on a secret value Safe Context must hide, such as whether a key is live). At most 2 tasks may
     carry the tag, and the tags are fixed before any run;
   - otherwise a **failure**.
     A run that crashes or times out is retried once; if it fails again, the task is a failure.
8. **Pass bar: at most 2 failures**, that is at least 23 of 25 tasks (92%) as good or an expected
   cost.
   Expected costs are reported on their own line, never folded into "as good".

## What it doesn't measure

- **Leaks.** The leak eval (`scripts/leak-eval.ts`) measures what gets through. This test only
  asks whether the work is still good.
- **Speed and cost.** Reported, not scored.

## Running it

```bash
# No Claude calls: builds the folders, starts the agent, sends every task's input files through
# the plugin's hooks, and runs the scoring and report on stand-in results.
SC_TIER1_MODEL_DIR=… SC_TIER2_MODEL=gemma4:e4b-it-q4_K_M \
  pnpm --filter @safecontext/agent exec tsx scripts/taste/taste.ts --dry-run

# How many Claude calls a real run makes, without making any.
pnpm --filter @safecontext/agent exec tsx scripts/taste/taste.ts --plan

# The real run. Calls Claude: 50 sessions and 50 judge calls. Ask before running it (#162).
SC_TIER1_MODEL_DIR=… SC_TIER2_MODEL=gemma4:e4b-it-q4_K_M \
  pnpm --filter @safecontext/agent exec tsx scripts/taste/taste.ts --model sonnet --judge-model sonnet
```

Tasks run one at a time, and each is saved to `<keep>/progress.json` once judged: run again with
the same `--keep` to carry on where it stopped. If Claude Code says the usage limit is reached, the
run waits and tries that task again every 15 minutes (`--on-limit wait`, `--wait-minutes 15`), or
stops (`--on-limit stop`). A session cut off by the limit is started again from scratch, never scored.
Only Claude Code's own error output counts as a limit, never Claude's text. After 12 hours of
waiting on one task (`--max-waits`), the run stops as with `--on-limit stop`.
`progress.json` records the session model, judge model and judge version, `--ref` and whether it
was a dry run, and a run with other settings refuses that folder. `--rejudge` may use another judge
model or version; it writes its verdicts over the folder's, so copy the folder first to keep the
old ones. A folder from
the first version of the runner (`results.json`, no `progress.json`) can still be judged again
with `--rejudge`.

### Which agent the safe sessions talk to

The safe sessions use a copy of `plugin/` whose HTTP hooks point at the agent this script starts
(on a free port, never 4747). The SessionStart hook is a script, `plugin/scripts/agent-status.sh`,
which finds the agent through `SC_AGENT_PORT`, so safe sessions get `SC_AGENT_PORT` set to the test
agent's port (raw sessions and the judge get no `SC_*` variable). Before any session, in every mode
`--dry-run` included, the runner checks that every hook in the plugin copy goes to the test agent
and that the SessionStart script, run with a safe session's environment, prints exactly what the
test agent's `/v1/session-start` sends. If not, it stops.

**Runs before this fix (up to and including those of 3–4 Dec 2026)** gave the safe sessions no
`SC_AGENT_PORT`, so their SessionStart script fell back to port 4747: what Claude was told about
placeholders at the start came from whatever agent was running there (usually a developer's own),
not from the agent under test. Every other hook did go to the agent under test. You can see it in a
kept run's `runs/<task>-safe/stream.jsonl`: the SessionStart `hook_response` lacks the line #166
added ("…don't explain placeholders to the user unless they ask").

Options: `--tasks D01,P03` (a subset), `--concurrency 1`, `--macrohard ~/github/MacroHard`,
`--out ../../ml/results/taste-v2.md`, `--keep <dir>` (where runs are kept; default a temp folder),
`--rejudge <dir>` (judge and score a kept run again, without new sessions).
