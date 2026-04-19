import { useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, FormEvent } from "react";
import type { Square } from "chess.js";
import { Chessboard } from "react-chessboard";
import {
  ANALYSIS_DEPTH,
  createAnalysisCacheKey,
  readCachedReview,
  writeCachedReview,
} from "./lib/analysisCache";
import {
  classificationLabels,
  coachCopy,
  classifyMove,
  formatCentipawnLoss,
  formatEval,
} from "./lib/classify";
import { StockfishClient } from "./lib/engine/stockfishClient";
import { importFromText, listRecentGames } from "./lib/importers";
import { formatMoveNumber, parsePgn, samplePgn, uciToSquares } from "./lib/pgn";
import type { Classification, ImportedGameSummary, MoveReview, ReviewData } from "./lib/types";

type Orientation = "white" | "black";
type ImportSource = "chesscom" | "lichess";
type BoardArrow = [Square, Square, string];

type AnalysisProgress = {
  phase: "idle" | "cache" | "analyzing" | "complete" | "error";
  analyzed: number;
  total: number;
  message: string;
};

const classificationOrder: Classification[] = [
  "brilliant",
  "great",
  "best",
  "excellent",
  "good",
  "inaccuracy",
  "mistake",
  "blunder",
  "book",
  "forced",
  "pending",
  "error",
];

function App() {
  const [importText, setImportText] = useState(samplePgn);
  const [review, setReview] = useState<ReviewData>(() => parsePgn(samplePgn));
  const [selectedPly, setSelectedPly] = useState(0);
  const [error, setError] = useState("");
  const [orientation, setOrientation] = useState<Orientation>("white");
  const [analysisRun, setAnalysisRun] = useState(0);
  const [isImporting, setIsImporting] = useState(false);
  const [importSource, setImportSource] = useState<ImportSource>("chesscom");
  const [username, setUsername] = useState("");
  const [recentGames, setRecentGames] = useState<ImportedGameSummary[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentAttempted, setRecentAttempted] = useState(false);
  const [progress, setProgress] = useState<AnalysisProgress>({
    phase: "idle",
    analyzed: 0,
    total: 0,
    message: "Ready",
  });
  const engineRef = useRef<StockfishClient | null>(null);

  const selectedMove = selectedPly > 0 ? review.moves[selectedPly - 1] : null;
  const currentPosition = review.positions[selectedPly] ?? review.positions[0];
  const gameTitle = `${review.headers.White ?? "White"} vs ${review.headers.Black ?? "Black"}`;
  const currentEval = selectedMove?.evalAfter ?? 0;
  const whiteEvalShare = clamp(50 + currentEval * 6, 5, 95);

  const counts = useMemo(() => {
    return review.moves.reduce<Record<Classification, number>>(
      (totals, move) => {
        totals[move.classification] += 1;
        return totals;
      },
      Object.fromEntries(classificationOrder.map((classification) => [classification, 0])) as Record<
        Classification,
        number
      >,
    );
  }, [review.moves]);

  const keyMoments = useMemo(() => {
    const priority = review.moves.filter((move) =>
      ["brilliant", "great", "blunder", "mistake"].includes(move.classification),
    );

    if (priority.length > 0) return priority.slice(0, 6);

    return review.moves
      .filter((move) => ["inaccuracy", "best"].includes(move.classification))
      .slice(0, 6);
  }, [review.moves]);

  const boardArrows = useMemo(() => buildBoardArrows(selectedMove), [selectedMove]);

  useEffect(() => {
    return () => engineRef.current?.terminate();
  }, []);

  useEffect(() => {
    const abortController = new AbortController();

    runAnalysis(review, abortController.signal).catch((analysisError: unknown) => {
      if (abortController.signal.aborted) return;
      const message =
        analysisError instanceof Error ? analysisError.message : "Stockfish analysis failed.";
      setError(message);
      setProgress({
        phase: "error",
        analyzed: 0,
        total: review.moves.length,
        message,
      });
    });

    return () => abortController.abort();
  }, [analysisRun]);

  async function runAnalysis(targetReview: ReviewData, signal: AbortSignal) {
    setProgress({
      phase: "cache",
      analyzed: 0,
      total: targetReview.moves.length,
      message: "Checking saved analysis",
    });

    const cacheKey = await createAnalysisCacheKey(targetReview.normalizedPgn);
    const cachedReview = await readCachedReview(cacheKey);
    if (signal.aborted) return;

    if (cachedReview) {
      setReview({
        ...cachedReview,
        moves: cachedReview.moves.map((move) => ({
          ...move,
          status: move.status === "analyzed" ? "cached" : move.status,
        })),
      });
      setProgress({
        phase: "complete",
        analyzed: cachedReview.moves.length,
        total: cachedReview.moves.length,
        message: "Loaded saved Stockfish analysis",
      });
      return;
    }

    const engine = getEngine();
    let workingReview: ReviewData = {
      ...targetReview,
      moves: targetReview.moves.map((move) => ({
        ...move,
        status: "pending" as const,
        ...(move.isBook ? coachCopy.book : coachCopy.pending),
      })),
    };

    setReview(workingReview);
    setProgress({
      phase: "analyzing",
      analyzed: 0,
      total: workingReview.moves.length,
      message: `${engine.getProfile()} warming up`,
    });

    for (const move of workingReview.moves) {
      if (signal.aborted) return;

      const analyzingMove = {
        ...move,
        status: "analyzing" as const,
      };
      workingReview = updateMove(workingReview, analyzingMove);
      setReview(workingReview);

      let analyzedMove: MoveReview;

      if (move.isBook || move.legalMoveCount <= 1) {
        const classification = move.isBook ? "book" : "forced";
        analyzedMove = {
          ...analyzingMove,
          classification,
          status: "analyzed",
          centipawnLoss: 0,
          ...coachCopy[classification],
        };
      } else {
        const [before, after] = await Promise.all([
          engine.analyze({
            fen: move.fenBefore,
            depth: ANALYSIS_DEPTH,
            multiPv: 2,
            signal,
          }),
          engine.analyze({
            fen: move.fenAfter,
            depth: ANALYSIS_DEPTH,
            multiPv: 1,
            signal,
          }),
        ]);
        analyzedMove = classifyMove(analyzingMove, before, after);
      }

      workingReview = updateMove(workingReview, analyzedMove);
      setReview(workingReview);
      setProgress({
        phase: "analyzing",
        analyzed: analyzedMove.ply,
        total: workingReview.moves.length,
        message: `Analyzed ${analyzedMove.ply} / ${workingReview.moves.length} plies`,
      });
    }

    await writeCachedReview(cacheKey, workingReview);
    setProgress({
      phase: "complete",
      analyzed: workingReview.moves.length,
      total: workingReview.moves.length,
      message: "Stockfish analysis complete",
    });
  }

  async function handleImportSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsImporting(true);
    setError("");

    try {
      const pgn = await importFromText(importText);
      setImportText(pgn);
      loadPgn(pgn);
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Could not import that game.");
    } finally {
      setIsImporting(false);
    }
  }

  async function handleRecentSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRecentLoading(true);
    setRecentAttempted(true);
    setRecentGames([]);
    setError("");

    try {
      setRecentGames(await listRecentGames(importSource, username));
    } catch (recentError) {
      setError(recentError instanceof Error ? recentError.message : "Could not load recent games.");
    } finally {
      setRecentLoading(false);
    }
  }

  async function handleFileDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file) return;

    try {
      const text = await file.text();
      setImportText(text);
      loadPgn(text);
    } catch {
      setError("That file could not be read.");
    }
  }

  function loadPgn(pgn: string) {
    const parsed = parsePgn(pgn);
    setReview(parsed);
    setSelectedPly(0);
    setError("");
    setAnalysisRun((run) => run + 1);
  }

  function useSample() {
    setImportText(samplePgn);
    loadPgn(samplePgn);
  }

  function goToPly(nextPly: number) {
    setSelectedPly(clamp(nextPly, 0, review.moves.length));
  }

  function getEngine() {
    if (!engineRef.current) {
      engineRef.current = new StockfishClient();
    }

    return engineRef.current;
  }

  return (
    <main className="app-shell">
      <section className="review-workspace" aria-label="Chess game reviewer">
        <div className="workspace-header">
          <div>
            <p className="eyebrow">Stockfish review</p>
            <h1>Review the moments that changed the game.</h1>
          </div>
          <div className="header-status">
            <div className="result-chip">{review.headers.Result ?? "*"}</div>
            <div className={`analysis-chip ${progress.phase}`}>
              {progress.message}
              {progress.total > 0 ? (
                <span>
                  {progress.analyzed}/{progress.total}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {error ? <p className="app-error">{error}</p> : null}

        <div className="main-grid">
          <section className="board-panel" aria-label="Current board position">
            <div className="game-meta">
              <div>
                <span>Game</span>
                <strong>{gameTitle}</strong>
              </div>
              <button
                className="ghost-button"
                type="button"
                onClick={() => setOrientation((side) => (side === "white" ? "black" : "white"))}
              >
                Flip board
              </button>
            </div>

            <div className="board-layout">
              <div className="eval-bar" aria-label={`Evaluation: ${formatEval(currentEval)}`}>
                <div className="eval-black" style={{ height: `${100 - whiteEvalShare}%` }} />
                <div className="eval-white" style={{ height: `${whiteEvalShare}%` }} />
              </div>
              <div className="board-stage">
                <Chessboard
                  id="review-board"
                  position={currentPosition}
                  boardOrientation={orientation}
                  arePiecesDraggable={false}
                  animationDuration={180}
                  customBoardStyle={{
                    borderRadius: "8px",
                    boxShadow: "0 18px 45px rgba(18, 31, 26, 0.16)",
                  }}
                  customDarkSquareStyle={{ backgroundColor: "#5b8c78" }}
                  customLightSquareStyle={{ backgroundColor: "#edf3ef" }}
                  customArrows={boardArrows}
                />
              </div>
            </div>

            <div className="transport">
              <button type="button" onClick={() => goToPly(0)}>
                Start
              </button>
              <button type="button" onClick={() => goToPly(selectedPly - 1)}>
                Previous
              </button>
              <span>
                Ply {selectedPly} of {review.moves.length}
              </span>
              <button type="button" onClick={() => goToPly(selectedPly + 1)}>
                Next
              </button>
              <button type="button" onClick={() => goToPly(review.moves.length)}>
                End
              </button>
            </div>
          </section>

          <aside className="coach-panel" aria-label="Coach explanation" aria-live="polite">
            {selectedMove ? (
              <>
                <div
                  className={`classification-pill ${selectedMove.classification}`}
                  aria-label={`Move classification: ${
                    classificationLabels[selectedMove.classification]
                  }`}
                >
                  {classificationLabels[selectedMove.classification]}
                </div>
                <h2>{formatMoveNumber(selectedMove)}</h2>
                <p className="coach-title">{selectedMove.title}</p>
                <p>{selectedMove.explanation}</p>
                <div className="engine-snapshot">
                  <div>
                    <span>Eval before</span>
                    <strong>{formatEval(selectedMove.evalBefore)}</strong>
                  </div>
                  <div>
                    <span>Eval after</span>
                    <strong>{formatEval(selectedMove.evalAfter)}</strong>
                  </div>
                  <div>
                    <span>Best move</span>
                    <strong>{selectedMove.bestMove ?? "..."}</strong>
                  </div>
                  <div>
                    <span>Loss</span>
                    <strong>{formatCentipawnLoss(selectedMove.centipawnLoss)}</strong>
                  </div>
                </div>
                <div className="lesson-box">
                  <span>Training habit</span>
                  <p>{selectedMove.lesson}</p>
                </div>
              </>
            ) : (
              <>
                <div className="classification-pill pending">Ready</div>
                <h2>Load a game and step through it.</h2>
                <p className="coach-title">The coach panel follows the selected move.</p>
                <p>
                  Paste PGN, use a supported game URL, drop a PGN file, or import a recent public
                  game by username.
                </p>
                <div className="lesson-box">
                  <span>How to use it</span>
                  <p>Click a move after Stockfish finishes to review the evaluation swing.</p>
                </div>
              </>
            )}
          </aside>
        </div>

        <div className="lower-grid">
          <section
            className="input-panel"
            aria-label="Game import"
            onDrop={handleFileDrop}
            onDragOver={(event) => event.preventDefault()}
          >
            <div className="section-heading">
              <div>
                <p className="eyebrow">Import</p>
                <h2>PGN or URL</h2>
              </div>
              <button className="ghost-button" type="button" onClick={useSample}>
                Use sample
              </button>
            </div>
            <form onSubmit={handleImportSubmit}>
              <textarea
                value={importText}
                onChange={(event) => setImportText(event.target.value)}
                spellCheck={false}
                aria-label="PGN text or game URL"
              />
              <p className="drop-hint">Drop a .pgn file here, or paste a Chess.com / Lichess URL.</p>
              <button className="primary-button" type="submit" disabled={isImporting}>
                {isImporting ? "Importing..." : "Load and analyze"}
              </button>
            </form>

            <form className="username-import" onSubmit={handleRecentSubmit}>
              <div className="username-row">
                <select
                  value={importSource}
                  onChange={(event) => setImportSource(event.target.value as ImportSource)}
                  aria-label="Import source"
                >
                  <option value="chesscom">Chess.com</option>
                  <option value="lichess">Lichess</option>
                </select>
                <input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="Username"
                  aria-label="Username"
                />
                <button className="ghost-button" type="submit" disabled={recentLoading}>
                  {recentLoading ? "Loading..." : "Recent games"}
                </button>
              </div>
              {recentGames.length > 0 ? (
                <div className="recent-games" aria-label="Recent games">
                  {recentGames.map((game) => (
                    <button
                      key={game.id}
                      type="button"
                      onClick={() => {
                        setImportText(game.pgn);
                        loadPgn(game.pgn);
                      }}
                    >
                      <span>
                        {game.white} vs {game.black}
                      </span>
                      <small>
                        {game.result} / {game.opponent} / {game.timeControl} / {game.playedAt}
                      </small>
                    </button>
                  ))}
                </div>
              ) : recentAttempted && !recentLoading ? (
                <p className="drop-hint">No recent games loaded yet. Check the username and source.</p>
              ) : null}
            </form>
          </section>

          <section className="move-panel" aria-label="Move list">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Moves</p>
                <h2>Replay</h2>
              </div>
              <div className="move-count">{review.moves.length} plies</div>
            </div>
            <div className="move-list">
              {review.moves.map((move) => (
                <button
                  key={`${move.ply}-${move.san}`}
                  type="button"
                  className={`move-button ${move.classification} ${
                    selectedPly === move.ply ? "active" : ""
                  } ${move.status === "analyzing" ? "analyzing" : ""}`}
                  onClick={() => goToPly(move.ply)}
                >
                  <span>
                    {move.color === "w" ? `${move.moveNumber}.` : ""}
                    {move.san}
                  </span>
                  <small>{classificationLabels[move.classification]}</small>
                </button>
              ))}
            </div>
          </section>

          <section className="summary-panel" aria-label="Review summary">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Summary</p>
                <h2>Teaching Queue</h2>
              </div>
            </div>
            <div className="stats-grid">
              {classificationOrder
                .filter((classification) => counts[classification] > 0)
                .map((classification) => (
                  <div key={classification} className="stat">
                    <span>{classificationLabels[classification]}</span>
                    <strong>{counts[classification]}</strong>
                  </div>
                ))}
            </div>
            <div className="key-moments">
              {keyMoments.length > 0 ? (
                keyMoments.map((move) => (
                  <button key={`key-${move.ply}`} type="button" onClick={() => goToPly(move.ply)}>
                    <span>{formatMoveNumber(move)}</span>
                    <small>{move.title}</small>
                  </button>
                ))
              ) : (
                <p className="empty-state">Stockfish is still building the teaching queue.</p>
              )}
            </div>
          </section>
        </div>
      </section>
    </main>
  );
}

function updateMove(review: ReviewData, move: MoveReview): ReviewData {
  return {
    ...review,
    moves: review.moves.map((current) => (current.ply === move.ply ? move : current)),
  };
}

function buildBoardArrows(move: MoveReview | null) {
  if (!move) return [];

  const arrows: BoardArrow[] = [[move.from, move.to, "rgb(218, 78, 65)"]];
  const bestSquares = uciToSquares(move.bestMove);

  if (bestSquares && move.bestMove !== move.uci) {
    arrows.unshift([bestSquares[0] as Square, bestSquares[1] as Square, "rgb(47, 125, 95)"]);
  }

  return arrows;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export default App;
