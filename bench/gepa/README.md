# bench/gepa: GEPA prompt optimisation over the benchmark

Evolves one skill component (default `assets/generation-agent-prompt.md`) by reflection,
scoring each candidate with the benchmark in `bench/`. Issue #26.

## How it works

1. Sample a minibatch of corpus ids, deterministically from `GEPA_SEED`.
2. Score the seed (unchanged skill) on the minibatch with `bench/run.sh`.
3. Each round: pick a parent from the Pareto front, ask the reflection model for the full
   revised component (its prompt is `reflect-prompt.md`, filled with the parent's component
   and feedback), copy the skill tree to `cand-N` with the component replaced, run
   `bench/run.sh` on the minibatch, and judge `cand-N` against its parent with
   `bench/judge.sh` in both orders with reasons enabled.
4. Feedback for the next reflection is the judge's reason for each case the candidate
   lost, plus `validate-prompt.sh` warnings. The seed has no judge history, so round 1
   sees validator warnings only.
5. A candidate joins the front if it wins at least one case and no other winner beats it
   on every case. Scores are relative to each candidate's own parent, so dominance across
   different parents is approximate.

## Cost

Each round costs about `BATCH` generations, `2 x BATCH` judgements and one reflection call,
all real model calls. `GEPA_DRY_RUN=1` prints the plan and the first reflection prompt and
calls nothing.

## Run

```bash
GEPA_ROUNDS=4 GEPA_BATCH=6 GEPA_SEED=1 bash bench/gepa/gepa.sh
GEPA_DRY_RUN=1 bash bench/gepa/gepa.sh      # no model calls
```

Options: `GEPA_TARGET`, `GEPA_ROUNDS` (4), `GEPA_BATCH` (6), `GEPA_SEED` (1),
`GEPA_REFLECT_CMD` (`claude -p --tools "" --model opus` (no tools, like the judge); reads the prompt on stdin, prints the new
component), `GEPA_OUT` (`bench/results/gepa-<timestamp>`), `GEPA_JOBS` (4), and
`BENCH_JUDGE_MODEL` (judge model, default `opus`).

## Output

In `GEPA_OUT`:

- `front.jsonl`: the current Pareto front (candidate, parent, per-case scores, wins, losses, net)
- `records.jsonl`: every candidate that was evaluated or discarded
- `best.md`: the best front member's component (the seed's if nothing beat its parent)
- `report.md`: rounds, scores, front, and `diff -u` of best against the original
- `cand-N/`: full skill-tree copies; `results/`: run and judge output; `logs/`

The repo's skill files are never modified. The script prints the command to adopt the
result. Review `report.md` first, then run it yourself:

```bash
cp bench/results/gepa-<timestamp>/best.md skills/prompt-improver/assets/generation-agent-prompt.md
```

Then run `bench/run.sh` and `bench/judge.sh` on the full corpus against the baseline before
keeping the change.
