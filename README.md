# Faster makefun-diff

A faster drop-in for make.fun's own makefun-diff 1.0.0: for every case's input `{ old, new }`, it returns exactly makefun-diff's patch, as one JSON string — measured ~2.5× faster than the house baseline on the practice set on this machine.

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Farras45/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Farras45/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

## How it works

- `solve.js` — dependency-free ES module exporting `run(input)`. Line interning (each distinct line string mapped to an int once, so the hot loop compares ints), Myers's greedy search over packed `Int32Array` V rows with backtracking from the stored V values, and a greedy common-subsequence pass that proves the edit distance bound so the search runs only inside the cone of diagonals that can still reach the final diagonal. Byte-identical output to makefun-diff 1.0.0 on the practice set (4/4) and on 3,000+ fuzz cases.
- `main.ts` — the program the harness runs: reads every case from `/input/cases.json`, answers each alone with `run`, writes `/output/answers.json`. Turns V8's incremental marking off before importing `solve.js`, and clears only the contents of `/output` (never the directory itself).

Built for the make.fun bounty [Diff two texts faster, 27 November 2026](https://make.fun/bounty/diff-speed-01-run-20261126?ref=5pr0457j).
