# Chess Reviewer — Improvement Plan

A roadmap to take the project from Phase‑1 prototype to a stellar chess review app. The core idea is preserved throughout:

> **Stockfish decides what happened. The app decides what matters. The LLM explains how to improve.**

---

## Where the project stands today

Solid Phase‑1 MVP — clean React + Vite + chess.js + react-chessboard. The data shape in `src/App.tsx` already anticipates Stockfish (`evalBefore/After`, `bestMove`, `classification`), mock coach copy is well-written, and the layout, palette, and a11y labels are already above average. The `stockfish` npm package is installed but unused.

### Key gaps vs. a "stellar" review app

- All analysis is mocked — no real engine, no LLM.
- No eval graph, no best-move arrow from engine, no per-move engine lines.
- No Chess.com / Lichess import.
- No keyboard navigation, no URL-shareable review state, no persistence.
- No tests, no linter, no CI, no error boundary, no loading states.
- `vite.config.ts` passes `react` (the function) instead of `react()` — works by accident, should be fixed.

---

## Phase 0 — Foundation tightening (small, high‑leverage)

Before new features, pay down tiny items that compound later.

1. Fix `vite.config.ts`: `plugins: [react()]`.
2. Add ESLint + Prettier + `typescript-eslint`, `eslint-plugin-react-hooks`, `eslint-plugin-jsx-a11y`. Add `lint`, `format`, `typecheck` scripts.
3. Split `src/App.tsx` (currently ~360 lines doing everything) into:
   - `src/features/review/` — `ReviewProvider` (context + reducer), `useReview` hook
   - `src/features/review/components/` — `BoardPanel`, `CoachPanel`, `MoveList`, `SummaryPanel`, `ImportPanel`, `EvalBar`, `EvalGraph`
   - `src/lib/pgn.ts` — parsing + normalization
   - `src/lib/classify.ts` — classification logic (testable, pure)
   - `src/lib/engine/` — Stockfish worker wrapper
   - `src/lib/types.ts` — shared types
4. Add Vitest + React Testing Library. Unit tests for `pgn.ts`, `classify.ts`, engine wrapper (with a stub), and a smoke test for the review reducer.
5. Add an `ErrorBoundary` around the app and a top-level `Toaster` for user-visible errors (replacing the single inline `error` state).
6. GitHub Actions CI: typecheck + lint + test on PR.

---

## Phase 1 — Real Stockfish in the browser (replaces the mock)

Run Stockfish as a Web Worker in the client. No backend required for v1, which keeps deploy trivial (static host) and cost zero.

1. Use a WASM build of Stockfish (the `stockfish` npm package ships one, or pin `stockfish.wasm` / `lila-stockfish-web` for NNUE). Load it via a dedicated Worker file under `src/lib/engine/stockfish.worker.ts`.
2. Build a typed UCI client: `Engine.analyze({ fen, depth, multiPv })` returning a Promise of `{ score: Cp | Mate, bestMove, pv, depth }`. Handle `info`/`bestmove` streaming and cancellation via `AbortSignal`.
3. Run a single engine instance with a job queue (one FEN at a time), surface progress (`analyzed X / N plies`) to the UI.
4. Persist completed analyses in `IndexedDB` keyed by PGN hash so re-opening a game is instant.
5. Fallback path: if `SharedArrayBuffer` / COOP+COEP headers aren't available (required for multi-threaded WASM), degrade to single-threaded WASM automatically. Document the Vite dev + production headers.

---

## Phase 2 — Move classification that matches strong review sites

Replace the mock bucket with a faithful algorithm. Put it in pure functions so it's unit-testable.

1. Convert cp/mate scores from the side‑to‑move frame to white‑frame consistently.
2. For each ply compute **centipawn loss** = `eval(bestMove) − eval(playedMove)` from the mover's perspective, using MultiPV=2 (played move vs. best).
3. Classification thresholds (tunable, exposed in a Settings drawer):
   - Best (played = engine top move)
   - Excellent (≤ 10 cp loss)
   - Good (≤ 25)
   - Inaccuracy (≤ 80)
   - Mistake (≤ 180)
   - Blunder (> 180)
4. Special cases: book moves (skip classification), only‑move (mark `forced`), winning‑to‑winning swings (downgrade severity), mate‑score handling, theoretical draws.
5. Detect **brilliant / great** moves: only move that maintains advantage, non-obvious sacrifice, engine top-1 with ≥ 2nd‑best gap and material down. Keep the bar high so it means something.
6. Add an optional opening book (Polyglot or a small built-in list) so the first ~8 moves aren't flagged.

---

## Phase 3 — Game import that actually works

1. Paste PGN (already works).
2. Paste Chess.com URL → fetch via `https://api.chess.com/pub/game/{id}` (or archives API for `username/YYYY/MM`).
3. Paste Lichess URL → `https://lichess.org/game/export/{id}?pgnInJson=true`.
4. "Import by username": list the last 20 games from either site with result, opponent, time control, and date; click to load.
5. Drag‑drop `.pgn` file.
6. Normalize: strip clocks/NAGs/variations for analysis, but preserve them for display.

---

## Phase 4 — The coaching layer (LLM, done right)

1. **Key‑moment selector** (pure function): top 3 blunders, top 2 mistakes, biggest eval swing, one strong/brilliant move, plus the critical turning point (largest win‑probability shift). Cap at ~6 moments per game to control cost and cognitive load.
2. Small serverless function (`/api/explain-move` on Vercel/Cloudflare) that takes structured engine evidence — not raw board text — and returns:
   - `title`, `whatHappened`, `whyItMatters`, `betterPlan`, `principle`, `drill`.
3. Prompt engineering:
   - System prompt forbids inventing engine lines; any concrete line must come from the provided PV.
   - Few-shot exemplars for each classification.
   - JSON schema response (structured outputs / tool call) so the UI never has to parse prose.
4. Streaming responses so the coach text appears progressively.
5. **Game summary** endpoint aggregates all key moments + opening ECO + phase stats into strengths/weaknesses/training plan.
6. Abuse / cost controls: rate limit by IP, cache by `(pgn-hash, model-version)`, BYO‑key option in Settings for power users.
7. Provider-agnostic: thin adapter so OpenAI / Anthropic / local Ollama all work.

---

## Phase 5 — Visualization that teaches

1. **Eval graph** (SVG, no chart lib needed) across the whole game; markers for blunders/mistakes/brilliants; click to jump to ply; hover shows mini‑eval + move.
2. **Eval bar** beside the board (animated, white‑frame).
3. Board arrows for: best move (green), played move when suboptimal (red), threat (amber). Use `customArrows` — already scaffolded.
4. Square highlights for squares in the principal variation on hover.
5. **Move‑list legend** with counts per classification (you already have the stats grid — link it to a filter).
6. Phase timeline chip (Opening / Middlegame / Endgame) driven by piece count + move number heuristics.

---

## Phase 6 — Interaction polish

1. Full **keyboard navigation**: ← → Home End for ply, ↑ ↓ to switch between key moments, `F` to flip board, `A` to toggle arrows, `?` for shortcut cheatsheet.
2. Touch/swipe on mobile.
3. URL‑shareable review state: `#/review?src=chesscom:123&ply=24` — great for sharing a specific mistake.
4. Copy FEN / Copy PGN / Download PGN buttons.
5. Loading skeletons + per‑ply "analyzing…" indicator tied to the real engine queue.
6. Dark mode via `prefers-color-scheme` + explicit toggle, persisted.
7. Replace the ad‑hoc PGN tag regex in `src/App.tsx` with `chess.js`'s header API once moves are loaded (safer, handles escaped quotes).
8. Accessibility pass: focus rings, `aria-live` on coach panel updates, board square announcements, respect `prefers-reduced-motion`.

---

## Phase 7 — Product features that make it feel alive

1. **Explore mode**: drop pieces to try alternatives from any position, engine analyzes the new line live, coach button generates a "why this is worse/better" blurb.
2. **Drill cards**: each key moment becomes a mini‑puzzle ("find the move you missed") with a solve/skip flow.
3. **Profile page** (local‑first, IndexedDB): reviewed games list, rolling blunder rate, opening repertoire heatmap, most common mistake themes (pins, back‑rank, hanging pieces — tagged by simple pattern detectors on blunders).
4. Exportable coach report as printable HTML / PDF.
5. PWA manifest + offline support (engine + reviewed games work offline; LLM calls obviously need network).

---

## Phase 8 — Credibility polish

1. Landing section (above the app on first visit) with the core pitch, a 20‑second demo GIF, and "Try a sample game" CTA.
2. Real branding: favicon, meta/OG tags in `index.html`, README with screenshots.
3. Empty states: friendly copy when no PGN is loaded, no key moments found, engine still warming up.
4. Privacy note: "Your games are analyzed in your browser. Coaching text is sent to `<provider>`."
5. One-click deploy (Vercel/Netlify) with correct COOP/COEP headers baked into `vercel.json` / `_headers`.

---

## Phase 9 — Stretch goals (only after the above feels great)

- Self-hosted Stockfish service for stronger depth on a button click.
- Accounts + cloud sync (Supabase) — only if users are asking for it.
- Opening explorer (Lichess masters/DB API) on the sidebar.
- Tactics tagger powered by simple motif detectors (double attack, discovered check, skewer) feeding the LLM prompt for richer lessons.
- Multi-language coaching.

---

## Suggested execution order (keeps a working app at every step)

1. Phase 0 foundation (2–3 short sessions).
2. Phase 1 real engine, still with current mock coach — ship it; suddenly the app is *useful*.
3. Phase 2 proper classification + Phase 5 eval bar + graph — now it *feels* like chess.com / Lichess.
4. Phase 3 imports — real games in, friction gone.
5. Phase 4 LLM coach (serverless) — the differentiator.
6. Phase 6 polish + Phase 8 credibility — ship‑ready.
7. Phase 7 drills/profile — retention.
8. Phase 9 as appetite allows.

---

## Recommended first PR

Phase 0 + a thin slice of Phase 1:

- Refactor `src/App.tsx` into the feature folder structure.
- Add a real Stockfish Web Worker with a typed UCI client.
- Wire it to replace `buildReviewMove`'s mock classification for the currently selected ply (end‑to‑end signal that the engine works).
- Add the eval bar beside the board.

Everything else stacks cleanly on that spine.
