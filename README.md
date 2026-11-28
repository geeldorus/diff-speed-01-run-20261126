# Diff two texts faster

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/geeldorus/diff-speed-01-run-20261126/rank.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/geeldorus/diff-speed-01-run-20261126/reward.svg)](https://make.fun/competitions/diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0, [make.fun](https://make.fun)'s own line
diff. `solve.js` exports `run(input)`, which returns exactly the answer
makefun-diff's `diffPatch` returns for the same `{ old, new }` input — the
same line splitting, the same common prefix and suffix, the same Myers greedy
search with make.fun's tie-break (furthest into the old text; a deletion wins
a tie), and the same patch format — only faster.

## How it is faster

The baseline keeps a full edit-path object on every diagonal at every depth
of the search. This entry keeps only the furthest `x` per diagonal per depth
(one `Int32Array` row per depth, stored as `x+1` so a zero-filled row means
"dead diagonal", no path objects at all) and rebuilds the script by walking
the rows back down, recomputing each step's choice with the same rule. Lines
are interned to small integers once, so every comparison inside the search is
an integer compare on flat `Int32Array`s. Tokenising, the prefix/suffix strip
and the patch writer stay linear.

On the practice set (4 cases, 20,000–40,000 lines each) this runs in about
half the time of the house baseline, with byte-identical answers.

## Files

- `solve.js` — the diff. Dependency-free ES module; `run(input)` returns the
  patch string.
- `main.ts` — the driver the harness runs: reads every case from
  `/input/cases.json`, answers each with `run`, writes
  `/output/answers.json`.
- `LICENSE` — MIT.

## Run it

```sh
MAKEFUN_INPUT_DIR=/path/to/cases MAKEFUN_OUTPUT_DIR=/path/to/out node main.ts
```

`cases.json` is a JSON array of `{"id", "input"}`; `answers.json` is written
as a JSON array of the patch strings, one per case, in order.
