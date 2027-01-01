# Alpha Scout: working notes for Claude

Read this first. It carries the decisions and context from earlier sessions so a new chat can pick up the work.

## The owner
- Jason (Sleeper "Nattieon", roster 7, team "Akari my beloved") does not code. Claude does all coding, testing, committing and pushing; explain results in plain language, no jargon.
- Least hassle: never hand him manual copy-paste steps. Work on one issue at a time. Don't open GitHub issues until it's time to solve them.
- His league: "Noob", Sleeper league id 1411809868335112192, 10 teams, NBA **Lock-In** mode (one locked game per slot; unlocked slots take their final game; Sleeper hides locks until the week ends).

## Site and branches
- `main` → https://nattieon.github.io/alpha-scout-app/ ; `experimental` → /lab/ (the lab). `data` branch = snapshots.
- Model / lock-math changes go to the **lab first**; promote to main only after he agrees. Display-only features (e.g. rankings modes) can go to both.
- `npm test` must pass on both branches before pushing. Pages workflow tests both.
- Commit messages end with the attribution lines the session gives you.

## Lock math (js/model.js), decisions already made
- Optimal stopping: V1 = mean, Vk = E[max(X, V(k-1))]; calls are made on win probability for the matchup, using the opponent's banked scores too.
- **Each player's remaining chances are his own.** Starters are pinned to their own slot (`positions: []`); no late-swap or bench backups count toward a starter's chances (he decided this: a swap-in who is much worse only saves you from a 0).
- `s.ifOut` = one "if he's ruled out" safety line: best bench player who fits and plays after the starter's last game; skips players with p(out) ≥ 0.5; ranked by (1 - p) × projection.
- Projections = Sleeper projection × recent-form ratio clamped to 0.75–1.25.
- **Keep a big game** (promoted to main Jan 1, he agreed): any score at or above the player's top-20% game (`BIG_GAME = 0.8`, `bigAt`, 5+ logged games) is locked even if the math says pass, and tonight's bar is capped at `bigAt`. Weeks 1-10 backtest: +96 ± 152 vs the old main (83 calls changed, 46 helped / 37 hurt).
- Safety cushion slider: effect ≈ 1 - √(V/(V+σ²)) per point, so one point moves a bar only ~0.1. Not a bug.

## Lab experiment 1 (promoted to main Jan 1)
- Lab rule "keep a big game": lock any score ≥ the player's 80th-percentile game (`BIG_GAME = 0.8`, `bigAt`), and tonight's bar is capped at `bigAt`.
- Backtest: `node scripts/backtest.mjs <jsDir> <dataDir>` (experimental branch). It replays every finished week, **all rosters**, using the **real nightly lineups** (mid-week lineup moves matter). Evaluations must always cover every week and every roster, never just his team.
- Result so far (weeks 1-8, 1,517 decisions, run Dec 16): main 74,017 vs lab 74,063 (+46, noise about ±257, so a wash). Main passing on a top-20% game: 44 times, right 16, net -146.
- Also tested Dec 16, rejected: "lock any game above his season average" = 72,372 (-1,645 ± 727 vs main). Same as main with 1 game left; loses with 2-3 games left because it locks barely-above-average games too early. Fixed thresholds of 1.1x-1.4x average were worse too (best 1.1x: 72,812). Never locking: 58,481; always locking tonight: 61,828.
- When asked: report calls the rule changed this week and how they turned out, rerun the backtest including the newest finished week, and recommend promote / tweak / drop.

## Lab experiment 2: per-minute score ranges (built Dec 28, his idea)
- Why: a check on 2,468 games showed the tool's ranges were too narrow, worst for players Sleeper projects under 30 (they beat the "top 10%" line 21% of the time) and those projections ran 3-4 low. His point: low-end players spike with minutes / rotation changes. Data agreed: under-30 projections get 8+ extra minutes in 13% of games (1-4% for others), and minutes are the biggest driver of a game's score.
- What (js/model.js `PM`, `perMinuteShape`, used in futureGames): mean = half Sleeper + half (his points-per-minute, half last 10 / half season) x expected minutes (half Sleeper's minutes, half his last 10); projections under 30 nudged up (lowShift 0.08). Range = his per-minute swings x minutes swings (his own last 20 + a league table per projection tier), widened per tier (stretch 1.2 / 1.1 / 1.1, fitted on Nov games, checked on Dec). Wider ranges for both teams' low-end players also move every other lock call, because calls are made on matchup win %.
- Range check on December games (not used for fitting): top/bottom 10% landed 10% / 11% (was 13% / 12%); under-30 players' top 10% now 10% (was 21%).
- Backtest weeks 1-9, all rosters, real nightly lineups: points if followed 85,634 vs old lab 85,389 vs main 85,277. Matched calls: +80 ± 316 vs old lab, +192 ± 345 vs main, so a wash so far (better ranges, not yet more points). Win % calibration unchanged (Brier 0.161 both; 70%+ calls stated 90%, right 85%).
- `scripts/backtest.mjs` now also writes each night's matchup win % with WINDUMP=file.
- Status: lab only; promote only if he agrees. Keep watching as weeks are added.

## Lab experiment 3: stacked absences (built Jan 1, his idea)
- Why: checked 2,468 games. With one key teammate out (8+ games, 38+ FP/G, 26+ min for that team) players beat Sleeper by only +0.6 (Sleeper already adjusts); with 2+ out they beat it by +4.4 and hit 1.5x their projection 26% of the time vs 12% (47 games, small). Defense-vs-position was also tested and rejected: no link to beating Sleeper (corr -0.01), Sleeper already prices it and the ratings are noise.
- What (js/model.js `INJ`, `keyTeammates`, `sitsOn`, `widenUpside`): on a game where 2+ of his team's key regulars sit (no Sleeper projection, or listed Out/IR/Suspended), mean x1.08 and upside widened x1.25.
- Backtest weeks 1-10: changed 8 of 1,982 calls, +16 ± 39. Too rare to judge yet.
- Player-specific pairs (KAT without OG: 62.1 vs 53.2 FP/G; both his 80+ games came in the 5 OG missed) are not modelled; a with/without split on the lock card was offered, not built.

## All lab experiments, weeks 1-10 backtest (run Jan 1, 1,979-1,982 calls)
- Points if followed: main 96,599; keep-a-big-game only 96,695; + per-minute 96,936; + stacked absences 96,952.
- Step by step (matched calls): big-game vs main +96 ± 152 (83 calls changed); per-minute on top +103 ± 333 (265 calls); stacked absences on top +16 ± 39 (8 calls); all three vs main +216 ± 367 (341 calls, 183 helped / 158 hurt).
- Win % calibration: main Brier 0.162, lab 0.160; 70%+ calls stated 88.7% / right 83.9% (main) vs 89.3% / 84.7% (lab). Still overconfident; cause not found yet.

## Rankings (js/rankings.js)
- Modes: points per game (default, also the lineup badges), **Lock-In value**, season total.
- Lock-In value = FP/G × spike factor. Spike factor = (V3 + V4)/2 of the lock math run on his games ÷ his average, blended with the league pool (every game of the top 150 players by FP/G with 8+ games, as game/avg; deep-bench players are left out because they swing far more and inflated everyone's factor), weighted n : 10. Typical ≈ ×1.28. Trade math should use `rankPlayers(..., { by: "lock" })` from js/rankings.js so it matches the site.
- The snapshot job writes `rankings/{league}/latest.json` and `latest.csv` on the data branch (includes lockValue, spikeFactor, lockRank) so other agents can read them:
  https://raw.githubusercontent.com/Nattieon/alpha-scout-app/data/rankings/1411809868335112192/latest.json

## Team analyzer (js/team.js)
- "Team" button next to Rankings. Best healthy lineup by Lock-In value (exact search), slots arranged so each slot means the same on every team (PG = best point guard; specific positions, then G/F, then UTIL), compared with the league median per slot.
- Ceiling & floor: share of games 60+ and under 35; per 3-game week: P(at least one 60+), P(all under 35 = dead slot). "Lock-In boost" = Lock-In lineup / average lineup - 1 vs the league.
- "League" tab: every team side by side (Lock-In value, 60+ slots/wk, dead slots/wk, boost; sortable) and a slot heatmap (each team's starter per slot vs league median).
- Possible next parts (not built): injury exposure & depth, weekly schedule, upgrade suggestions.

## Backup watchlist (js/backups.js)
- "Backups" button next to Team. For every key player (8+ games, 38+ FP/G, 26+ min) who has missed games, compares each teammate's FP/G and minutes in the team's games WITHOUT him vs WITH him (this season, games for that team only; a traded-in player counts from his first game there).
- Tags (on FP/G gained, among teammates scoring 20+ FP/G without him; minutes misled: deep-bench 3→12 min jumps): "Takes the role" = top gains 8+ FP/G, scores 25+ without him, next relevant teammate gains at most 65% as much; "Shared role" otherwise (committee, the Jaxson Hayes case); "Too few games" under 3 games without him; "Hasn't missed a game" with every candidate listed blank. Every teammate is listed per key player.
- "Worth a claim" = takes the role, free agent, and scored at least his 10th-best player's FP/G without him. Sections: out/questionable now (Sleeper injury status from the players dump), then a watchlist sorted by games missed.
- Why (his words): in this league waiting for proof loses the player; the edge is deciding ahead which backups are worth #1 (rolling waivers, no reset).
- Data: rankings' season summaries; each game now carries the team he played for that week (4th element).

## Trade valuation he uses
- Value over replacement = Lock-In value minus the best free agent's Lock-In value.
- Roster-aware mode: compare his top-10 lineup sums before and after the trade. In a 2-for-1 he cuts his worst player (keeps one slot open for streaming); the other team cuts its worst player or adds the best free agent.
- Possible future tool he mentioned: a trade analyzer (side A vs side B, stat comparison, plain and Lock-In modes). Not started; only build if he confirms.

## League managers: names to use in group-chat content
Cong (BocuaQuan, roster 3), Quan (anhquannghiem, 6), Trung (thaotheaccountant, 2), Jason (Nattieon, 7), Lam (Bachbachbitches, 1, commissioner), Tommy (bringbackbensimmons, 5), Hoang Anh (3ggr0ll, 4), Sang (cookmyass, 9), Tu (CEOatTOMFOOLERY, 10), Bill (BillVu, 8). Team names change often; go by roster id and username.

## Troubleshooting
- Pushes failing with 403 while reading works: Jason's GitHub account had dropped off the repo; re-adding the account to the repo fixed it (reconnecting the connector alone did not). Test with `git push --dry-run` before real pushes.

## Known Sleeper quirks
- League IR allows Out, Suspended and DNR only. When an IR player becomes healthy Sleeper should lock the roster, but this season it doesn't seem to enforce it (several managers moved lineups with a healthy player on IR).
