import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, DragEvent, FormEvent } from "react";
import { Chess, type Square } from "chess.js";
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
import {
  buildDeterministicCoachCards,
  DEFAULT_COACH_MODEL,
  generateStrategyCoachCards,
  readOpenAiApiKey,
  saveOpenAiApiKey,
} from "./lib/openaiCoach";
import { formatMoveNumber, parsePgn, samplePgn, uciToSquares } from "./lib/pgn";
import {
  extractStrategyEvents,
  getStrategyStats,
  getThemeLabel,
  STRATEGY_PROFILE_VERSION,
} from "./lib/strategy";
import {
  readStrategyCards,
  readStrategyEvents,
  saveStrategyGame,
  writeStrategyCards,
} from "./lib/strategyStore";
import type {
  Classification,
  ImportedGameSummary,
  MoveReview,
  ReviewData,
  StrategyCoachCard,
  StrategyEvent,
} from "./lib/types";

type Orientation = "white" | "black";
type ImportSource = "chesscom" | "lichess";
type BoardArrow = [Square, Square, string];
type CandidateStatus = "idle" | "loading" | "ready" | "empty" | "error";
type CandidateMove = {
  uci: string;
  from: Square;
  to: Square;
  san: string;
  scoreCp: number;
  lossCp: number;
  label: string;
  rank: number;
  quality: "best" | "good" | "okay" | "bad";
};
type CandidateMoveScore = Pick<CandidateMove, "uci" | "from" | "to" | "san" | "scoreCp">;

type AnalysisProgress = {
  phase: "idle" | "cache" | "analyzing" | "complete" | "error";
  analyzed: number;
  total: number;
  message: string;
};
type CoachStatus = {
  phase: "idle" | "loading" | "ready" | "error";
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
const CANDIDATE_DEPTH = 7;
const MAX_CANDIDATES = 6;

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
  const [selectedSquare, setSelectedSquare] = useState<Square | null>(null);
  const [candidateMoves, setCandidateMoves] = useState<CandidateMove[]>([]);
  const [candidateStatus, setCandidateStatus] = useState<CandidateStatus>("idle");
  const [strategyEvents, setStrategyEvents] = useState<StrategyEvent[]>([]);
  const [coachCards, setCoachCards] = useState<StrategyCoachCard[]>([]);
  const [apiKey, setApiKey] = useState(() => readOpenAiApiKey());
  const [coachStatus, setCoachStatus] = useState<CoachStatus>({
    phase: "idle",
    message: "Analyze games to build a strategy profile.",
  });
  const engineRef = useRef<StockfishClient | null>(null);

  const selectedMove = selectedPly > 0 ? review.moves[selectedPly - 1] : null;
  const currentPosition = review.positions[selectedPly] ?? review.positions[0];
  const gameTitle = `${review.headers.White ?? "White"} vs ${review.headers.Black ?? "Black"}`;
  const currentEval = selectedMove?.evalAfter ?? 0;
  const whiteEvalShare = clamp(50 + currentEval * 6, 5, 95);
  const strategyStats = useMemo(() => getStrategyStats(strategyEvents), [strategyEvents]);
  const shownCoachCards = coachCards.length > 0 ? coachCards : buildDeterministicCoachCards(strategyEvents);
  const canGenerateCoach = strategyEvents.length > 0 && coachStatus.phase !== "loading";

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

  const candidateArrows = useMemo(() => buildCandidateArrows(candidateMoves), [candidateMoves]);
  const boardArrows = useMemo(
    () => (candidateArrows.length > 0 ? candidateArrows : buildBoardArrows(selectedMove)),
    [candidateArrows, selectedMove],
  );
  const boardSquareStyles = useMemo(
    () => buildBoardSquareStyles(selectedSquare, candidateMoves),
    [selectedSquare, candidateMoves],
  );

  useEffect(() => {
    return () => engineRef.current?.terminate();
  }, []);

  useEffect(() => {
    let mounted = true;
    const profileId = getStrategyProfileId(username, importSource);

    readStrategyEvents(profileId)
      .then((events) => {
        if (mounted) setStrategyEvents(events);
      })
      .catch((strategyError: unknown) => {
        if (!mounted) return;
        setCoachStatus({
          phase: "error",
          message:
            strategyError instanceof Error
              ? strategyError.message
              : "Could not load the strategy profile.",
        });
      });

    return () => {
      mounted = false;
    };
  }, [username, importSource]);

  useEffect(() => {
    let mounted = true;
    const key = getStrategyProfileKey(username, importSource);

    readStrategyCards(key)
      .then((cards) => {
        if (mounted && cards) {
          setCoachCards(cards);
          setCoachStatus({
            phase: "ready",
            message: `Loaded saved ${cards[0]?.source === "llm" ? "AI" : "local"} strategy cards.`,
          });
        } else if (mounted) {
          setCoachCards([]);
        }
      })
      .catch(() => {
        if (mounted) setCoachCards([]);
      });

    return () => {
      mounted = false;
    };
  }, [username, importSource]);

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

  useEffect(() => {
    setSelectedSquare(null);
    setCandidateMoves([]);
    setCandidateStatus("idle");
  }, [currentPosition]);

  useEffect(() => {
    if (!selectedSquare) return;

    const abortController = new AbortController();

    analyzePieceCandidates(selectedSquare, currentPosition, abortController.signal);

    return () => abortController.abort();
  }, [selectedSquare, currentPosition]);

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
      await recordStrategyProfile(cachedReview);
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
    await recordStrategyProfile(workingReview);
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

  function loadPgn(pgn: string, preferredOrientation?: Orientation) {
    const parsed = parsePgn(pgn);
    const nextOrientation =
      preferredOrientation ?? inferOrientationForUsername(parsed.headers, username);

    setReview(parsed);
    if (nextOrientation) setOrientation(nextOrientation);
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

  function handleSquareClick(square: Square) {
    if (
      square === selectedSquare &&
      (candidateStatus === "loading" || candidateMoves.length > 0)
    ) {
      return;
    }

    const chess = new Chess(currentPosition);
    const piece = chess.get(square);

    if (!piece || piece.color !== chess.turn()) {
      setSelectedSquare(null);
      setCandidateMoves([]);
      setCandidateStatus("idle");
      return;
    }

    const legalMoves = chess.moves({ square, verbose: true });
    if (legalMoves.length === 0) {
      setSelectedSquare(square);
      setCandidateMoves([]);
      setCandidateStatus("empty");
      return;
    }

    setSelectedSquare(square);
    setCandidateMoves([]);
    setCandidateStatus("loading");
  }

  async function analyzePieceCandidates(square: Square, fen: string, signal: AbortSignal) {
    const chess = new Chess(fen);
    const piece = chess.get(square);
    const legalMoves = chess.moves({ square, verbose: true });

    if (!piece || piece.color !== chess.turn() || legalMoves.length === 0) {
      setCandidateMoves([]);
      setCandidateStatus(piece ? "empty" : "idle");
      return;
    }

    try {
      const uciMoves = legalMoves.map((move) => `${move.from}${move.to}${move.promotion ?? ""}`);
      const moveByUci = new Map(
        legalMoves.map((move) => [`${move.from}${move.to}${move.promotion ?? ""}`, move]),
      );
      const analysis = await getEngine().analyze({
        fen,
        depth: CANDIDATE_DEPTH,
        multiPv: Math.min(MAX_CANDIDATES, legalMoves.length),
        searchMoves: uciMoves,
        signal,
      });

      if (signal.aborted) return;

      const moverSign = chess.turn() === "w" ? 1 : -1;
      const scoredCandidates = analysis.lines
        .map((line, index) => {
          const uci = line.pv[0] ?? (index === 0 ? analysis.bestMove : "");
          const move = moveByUci.get(uci);
          if (!move) return null;

          const scoreCp = Math.round(line.whiteCentipawns * moverSign);
          return {
            uci,
            from: move.from,
            to: move.to,
            san: move.san,
            scoreCp,
          } satisfies CandidateMoveScore;
        })
        .filter((candidate): candidate is CandidateMoveScore => candidate !== null)
        .sort((left, right) => right.scoreCp - left.scoreCp);

      const bestScore = scoredCandidates[0]?.scoreCp ?? 0;
      const candidates = scoredCandidates
        .map((candidate, index) => {
          const lossCp = Math.max(0, bestScore - candidate.scoreCp);
          return {
            ...candidate,
            lossCp,
            label: formatCandidateLossLabel(lossCp),
            rank: index + 1,
            quality: getCandidateQuality(lossCp),
          } satisfies CandidateMove;
        })
        .slice(0, MAX_CANDIDATES);

      setCandidateMoves(candidates);
      setCandidateStatus(candidates.length > 0 ? "ready" : "empty");
    } catch (candidateError) {
      if (signal.aborted) return;
      setCandidateMoves([]);
      setCandidateStatus("error");
    }
  }

  function getEngine() {
    if (!engineRef.current) {
      engineRef.current = new StockfishClient();
    }

    return engineRef.current;
  }

  async function recordStrategyProfile(analyzedReview: ReviewData) {
    const profileId = getStrategyProfileId(username, importSource);
    const events = extractStrategyEvents(analyzedReview, {
      playerColor: inferOrientationForUsername(analyzedReview.headers, username),
      profileId,
    });

    await saveStrategyGame(analyzedReview, events, profileId);
    const storedEvents = await readStrategyEvents(profileId);
    const fallbackCards = buildDeterministicCoachCards(storedEvents);
    setStrategyEvents(storedEvents);
    setCoachCards((currentCards) => (currentCards.length > 0 ? currentCards : fallbackCards));
    setCoachStatus({
      phase: "ready",
      message:
        storedEvents.length > 0
          ? "Strategy evidence updated from analyzed games."
          : "No strategy events found yet. Analyze more games with meaningful eval swings.",
    });
  }

  async function handleGenerateCoach() {
    if (!canGenerateCoach) return;

    setCoachStatus({
      phase: "loading",
      message: apiKey.trim()
        ? `Asking ${DEFAULT_COACH_MODEL} for grounded strategy cards.`
        : "No API key saved. Showing local fallback cards.",
    });

    try {
      let cards: StrategyCoachCard[];
      if (apiKey.trim()) {
        saveOpenAiApiKey(apiKey);
        cards = await generateStrategyCoachCards(strategyEvents, apiKey);
      } else {
        cards = buildDeterministicCoachCards(strategyEvents);
      }

      setCoachCards(cards);
      await writeStrategyCards(getStrategyProfileKey(username, importSource), cards);
      setCoachStatus({
        phase: "ready",
        message:
          cards[0]?.source === "llm"
            ? "AI strategy cards generated from local evidence."
            : "Local fallback strategy cards generated.",
      });
    } catch (coachError) {
      const fallbackCards = buildDeterministicCoachCards(strategyEvents);
      setCoachCards(fallbackCards);
      setCoachStatus({
        phase: "error",
        message:
          coachError instanceof Error
            ? `${coachError.message} Showing local fallback cards.`
            : "Could not generate AI coaching. Showing local fallback cards.",
      });
    }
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
                  customSquareStyles={boardSquareStyles}
                  customArrows={boardArrows}
                  onPieceClick={(_, square) => handleSquareClick(square)}
                  onSquareClick={handleSquareClick}
                />
                {selectedSquare && candidateStatus === "loading" ? (
                  <div className="candidate-overlay" aria-hidden="true">
                    <div
                      className="candidate-loader"
                      style={squareOverlayStyle(selectedSquare, orientation)}
                    >
                      <span />
                    </div>
                  </div>
                ) : null}
                {candidateMoves.length > 0 ? (
                  <div className="candidate-overlay" aria-hidden="true">
                    {candidateMoves.map((candidate) => (
                      <div
                        key={candidate.uci}
                        className="candidate-marker"
                        style={squareOverlayStyle(candidate.to, orientation)}
                      >
                        <span
                          className={`candidate-badge ${
                            candidate.quality
                          } ${candidate.rank === 1 ? "top" : ""}`}
                        >
                          {candidate.label}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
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
                        loadPgn(game.pgn, game.playerColor);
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

          <section className="summary-panel strategy-panel" aria-label="Strategy profile">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Strategy Profile</p>
                <h2>Pattern Cards</h2>
              </div>
              <div className={`strategy-status ${coachStatus.phase}`}>{coachStatus.message}</div>
            </div>

            <div className="strategy-stats">
              <div className="stat">
                <span>Games</span>
                <strong>{strategyStats.games}</strong>
              </div>
              <div className="stat">
                <span>Events</span>
                <strong>{strategyStats.events}</strong>
              </div>
              <div className="stat">
                <span>Loss</span>
                <strong>{strategyStats.totalLoss}</strong>
              </div>
            </div>

            <div className="coach-settings">
              <input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="OpenAI API key for local AI coach"
                aria-label="OpenAI API key"
              />
              <button
                className="ghost-button"
                type="button"
                disabled={!canGenerateCoach}
                onClick={handleGenerateCoach}
              >
                {coachStatus.phase === "loading" ? "Generating..." : "Generate strategy coach"}
              </button>
            </div>
            <p className="drop-hint">
              Browser key storage is for local development. Use a server proxy before hosting publicly.
            </p>

            <div className="strategy-cards">
              {shownCoachCards.length > 0 ? (
                shownCoachCards.map((card) => (
                  <article key={card.id} className="strategy-card">
                    <div className="strategy-card-header">
                      <span>{getThemeLabel(card.theme)}</span>
                      <small>{card.source === "llm" ? "AI coach" : "Local coach"} / {card.confidence}</small>
                    </div>
                    <h3>{card.title}</h3>
                    <p>{card.summary}</p>
                    <div className="strategy-examples">
                      {card.examples.map((example) => (
                        <button
                          key={example.eventId}
                          type="button"
                          onClick={() => goToPly(example.ply)}
                        >
                          <span>{example.move}</span>
                          <small>{example.evidence}</small>
                        </button>
                      ))}
                    </div>
                    <div className="strategy-habit">
                      <span>Training habit</span>
                      <p>{card.trainingHabit}</p>
                    </div>
                    <div className="strategy-habit">
                      <span>Review prompt</span>
                      <p>{card.reviewPrompt}</p>
                    </div>
                  </article>
                ))
              ) : (
                <div className="empty-state">
                  Analyze a game with eval swings to create local strategy evidence.
                </div>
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

function buildCandidateArrows(candidates: CandidateMove[]) {
  return candidates.map<BoardArrow>((candidate) => [
    candidate.from,
    candidate.to,
    getCandidateColor(candidate.quality),
  ]);
}

function buildBoardSquareStyles(selectedSquare: Square | null, candidates: CandidateMove[]) {
  const styles: Record<string, CSSProperties> = {};

  if (selectedSquare) {
    styles[selectedSquare] = {
      boxShadow: "inset 0 0 0 4px rgba(212, 154, 47, 0.95)",
    };
  }

  for (const candidate of candidates) {
    const existing = styles[candidate.to] ?? {};
    styles[candidate.to] = {
      ...existing,
      backgroundImage:
        candidate.quality === "bad"
          ? "radial-gradient(circle, rgba(218, 78, 65, 0.36) 0 34%, transparent 36%)"
          : candidate.quality === "okay"
            ? "radial-gradient(circle, rgba(212, 154, 47, 0.38) 0 34%, transparent 36%)"
            : "radial-gradient(circle, rgba(70, 178, 104, 0.42) 0 34%, transparent 36%)",
      boxShadow: `${existing.boxShadow ? `${existing.boxShadow}, ` : ""}inset 0 0 0 3px ${
        candidate.quality === "bad"
          ? "rgba(218, 78, 65, 0.54)"
          : candidate.quality === "okay"
            ? "rgba(212, 154, 47, 0.58)"
            : "rgba(55, 154, 88, 0.58)"
      }`,
    };
  }

  return styles;
}

function squareOverlayStyle(square: Square, orientation: Orientation): CSSProperties {
  const file = square.charCodeAt(0) - "a".charCodeAt(0);
  const rank = Number(square[1]);
  const orientedFile = orientation === "white" ? file : 7 - file;
  const orientedRank = orientation === "white" ? 8 - rank : rank - 1;

  return {
    left: `${orientedFile * 12.5}%`,
    top: `${orientedRank * 12.5}%`,
  };
}

function formatCandidateLossLabel(lossCp: number) {
  if (lossCp <= 5) return "Best";
  return `-${lossCp}`;
}

function getCandidateQuality(lossCp: number): CandidateMove["quality"] {
  if (lossCp <= 5) return "best";
  if (lossCp <= 25) return "good";
  if (lossCp <= 80) return "okay";
  return "bad";
}

function getCandidateColor(quality: CandidateMove["quality"]) {
  if (quality === "bad") return "rgba(218, 78, 65, 0.72)";
  if (quality === "okay") return "rgba(212, 154, 47, 0.74)";
  return "rgba(55, 154, 88, 0.75)";
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function inferOrientationForUsername(
  headers: Record<string, string>,
  username: string,
): Orientation | undefined {
  const cleanUsername = username.trim().toLowerCase();
  if (!cleanUsername) return undefined;

  if (headers.White?.trim().toLowerCase() === cleanUsername) return "white";
  if (headers.Black?.trim().toLowerCase() === cleanUsername) return "black";
  return undefined;
}

function getStrategyProfileKey(username: string, source: ImportSource) {
  return {
    username: username.trim() || undefined,
    source,
    version: STRATEGY_PROFILE_VERSION,
  };
}

function getStrategyProfileId(username: string, source: ImportSource) {
  return `${STRATEGY_PROFILE_VERSION}:${source}:${username.trim().toLowerCase() || "anonymous"}`;
}

export default App;
