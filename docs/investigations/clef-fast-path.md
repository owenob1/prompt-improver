# Clef as the fast path's decision model

*Branch `claude/project-thread-37q66y` · 2026-12-20 · status: **measured; the fast tiers still lose to opus. Not recommended to ship.***

## Question

The v2 fast path (see [jev-v2-architecture.md](./jev-v2-architecture.md)) lost to opus with TypeSafe Jev 1.13. Cloudflare's Clef models on Workers AI (`@cf/cloudflare/clef-2`, `clef`, `clef-flash`) speak the same System One schema and score higher than Jev on Cloudflare's published decision benchmarks. Does swapping the decision model make the fast path good enough to ship a bring-your-own decision-model key and Clef tiers (issue #21)?

## What changed

- `lib/jev.sh` gains a `cloudflare` provider: `POST /client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/run/@cf/cloudflare/<model>` with `CLOUDFLARE_API_TOKEN`. It is picked automatically when the model is `clef*`.
- Clef takes at most **64 questions per request** (Jev took the engine's 300-question L1 call in one go). The client splits a call into chunks of 64, posts them concurrently and merges the answers. Score criteria were already lists, so no other translation is needed.
- The branch now carries the v2 generator from `main` (PR #20), so the opus baseline and tiers B and C use the current generator.
- `bench/jev/run.sh` accepts `mode@model`, e.g. `BENCH_MODES="off auto@clef-2"`.
- Smoke group `[26]` checks chunking, the endpoint, the model selector and that the token stays off curl's argv.

## Calibration (29 + 1 requests about this repo, `bench/jev/authoring/calibrate.sh`)

| model | right cell on fitting requests | near-misses rejected | tiers A / B / C |
|---|---|---|---|
| Jev 1.13 (Sept) | 23/23 | 6/6 | 9 / 13 / 1 (29 requests) |
| **clef-2** | **23/23** | **7/7** | 20 / 3 / 7 |
| clef | 23/23 | 7/7 | 13 / 4 / 13 |
| clef-flash | 20/23 | 7/7 | 16 / 1 / 13 |

Clef-2 routes as accurately as Jev and is more decisive: more requests clear every guard and compile with no LLM at all.

## Benchmark (40-request corpus, opus judge, every pair judged in both orders)

| mode | path | n | p50 | valid | win/tie/loss vs opus |
|---|---|---|---|---|---|
| opus alone (v2 generator) | llm | 40 | 34.6 s | 40/40 | – |
| auto@clef-2 | A (compiled, no LLM) | 8 | **2.3 s** | 8/8 | **0/0/16** |
| auto@clef-2 | B (compiled + sonnet gaps) | 5 | 14.1 s | 5/5 | 1/0/9 |
| auto@clef-2 | C (opus + Clef grounding) | 26 | 37.3 s | 26/26 | 32/0/20 |
| auto@clef | A | 5 | 3.8 s | 5/5 | 0/0/10 |
| auto@clef | B | 5 | 11.8 s | 5/5 | 2/0/8 |
| auto@clef | C | 29 | 37.7 s | 29/29 | 25/1/32 |
| auto@clef-flash | A | 8 | 2.4 s | 8/8 | 0/0/16 |
| auto@clef-flash | B | 3 | 12.4 s | 3/3 | 1/0/5 |
| auto@clef-flash | C | 28 | 36.1 s | 28/28 | 23/1/32 |
| **control:** a second opus sample | llm | 40 | 30.9 s | 40/40 | 24/0/56 |

One request per Clef model (r40, a request that is already a full spec) fell open to plain opus: one 64-question chunk carried a 251-option choice and went over Clef's 65,536-token request limit (HTTP 422). Fail-open worked as designed.

Decision-model latency on the benchmark (L1 call, five concurrent chunks): clef-2 p50 0.95 s / p95 1.5 s, clef-flash 1.2 s / 1.8 s, clef 2.0 s / 3.8 s.

## Reading the numbers

- **The control matters.** A second, identically configured opus run won only 24 of 80 verdicts against the first. Sample-to-sample variance under this judge is large, so a tier needs to clear roughly 30–60% before it says anything.
- **Tier A (the fast path itself) loses every verdict with every Clef model: 0/42.** That is well below the opus-vs-opus control. The judge's objections are the same as with Jev: compiled specs read as filled templates and miss request-specific content. A better decision model routes more requests to tier A, which only means more losses.
- **Tier B loses 4/43.** Also below the control.
- **Tier C (full opus generation plus Clef grounding) is at parity or better:** 32/20 with clef-2 on its 26 requests, where the control scored 17/35 on the same requests. With clef and clef-flash it is 25/32 and 23/32. Tier C is not faster than opus alone (37 s against 35 s), so it is a possible quality add-on, not a fast path.

## Verdict

**Clef fixes nothing that mattered.** Routing was never the bottleneck: Jev already picked the right cell 23/23. The limit is the compiled spec itself, which no decision model can write. Clef-2 is a better router than Jev (more decisive, about half the latency per call, same accuracy) and is the one to use if this branch is ever revisited, but on this corpus no tier is both faster than opus and as good.

Recommendation for issue #21:
- **Don't ship** a bring-your-own decision-model key or Clef tiers for the fast path.
- If grounding is worth pursuing, test `fast_path.mode = ground` with clef-2 on its own: it never serves a compiled spec, so it can only add context. It needs a larger corpus (and several opus samples per request) to separate the effect from judge noise, and it costs ~2 s of latency rather than saving any.

## Reproduce

```bash
export CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=…
export PROMPT_IMPROVER_CONFIG_DIR=$(mktemp -d)
echo '{"fast_path":{"allow_unreviewed":true}}' >"$PROMPT_IMPROVER_CONFIG_DIR/settings.json"
PROMPT_IMPROVER_JEV_MODEL=clef-2 bash bench/jev/authoring/calibrate.sh
BENCH_OUT=/tmp/b BENCH_MODES="off auto@clef-2 auto@clef auto@clef-flash" bash bench/jev/run.sh
BENCH_OUT=/tmp/b BENCH_MODES="auto@clef-2 auto@clef auto@clef-flash" bash bench/jev/judge.sh
BENCH_OUT=/tmp/b bash bench/jev/report.sh
```

Raw runs, specs, judgements, calibration tables and the control are in [`bench/jev/results-clef/`](../../bench/jev/results-clef).
