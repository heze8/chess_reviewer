import { Chess, type Color, type PieceSymbol } from "chess.js";
import { formatMoveNumber } from "./pgn";
import type {
  MoveReview,
  ReviewData,
  StrategyCoachCard,
  StrategyEvent,
  StrategyPhase,
  StrategySeverity,
  StrategyTheme,
} from "./types";

export const STRATEGY_PROFILE_VERSION = "strategy-profile-v1";
export const MIN_STRATEGY_LOSS = 40;

type ExtractStrategyOptions = {
  playerColor?: "white" | "black";
  profileId?: string;
};

type ThemeDetails = {
  theme: StrategyTheme;
  evidence: string;
};

const themeLabels: Record<StrategyTheme, string> = {
  opening_development: "Opening development",
  king_safety: "King safety",
  piece_activity: "Piece activity",
  pawn_structure: "Pawn structure",
  tactics: "Tactical awareness",
  endgame: "Endgame technique",
};

const themeHabits: Record<StrategyTheme, string> = {
  opening_development:
    "Before move 10, count developed minor pieces and castle before making another pawn or queen move.",
  king_safety:
    "When the center is open or about to open, treat king safety as a forcing problem, not a preference.",
  piece_activity:
    "Before choosing a plan, identify your least active piece and ask whether the move improves it.",
  pawn_structure:
    "Before pushing a pawn, name the square or pawn weakness it leaves behind.",
  tactics:
    "Run checks, captures, and threats before every move where the position is tactically loose.",
  endgame:
    "In simplified positions, activate the king and improve the worst piece before making passive pawn moves.",
};

export function extractStrategyEvents(review: ReviewData, options: ExtractStrategyOptions = {}) {
  const gameTitle = `${review.headers.White ?? "White"} vs ${review.headers.Black ?? "Black"}`;
  const playerMoveColor = options.playerColor === "white" ? "w" : options.playerColor === "black" ? "b" : null;
  const profileId = options.profileId ?? "local:anonymous";
  const events: StrategyEvent[] = [];

  for (const move of review.moves) {
    const evalLoss = Math.round(move.centipawnLoss ?? 0);
    if (evalLoss < MIN_STRATEGY_LOSS) continue;
    if (playerMoveColor && move.color !== playerMoveColor) continue;

    const phase = getPhase(move);
    const details = detectTheme(move, phase);

    events.push({
      id: `${profileId}:${review.id}:${move.ply}:${details.theme}`,
      profileId,
      reviewId: review.id,
      gameTitle,
      ply: move.ply,
      moveNumber: move.moveNumber,
      moveSan: formatMoveNumber(move),
      color: move.color,
      phase,
      theme: details.theme,
      severity: getSeverity(evalLoss),
      evalLoss,
      fen: move.fenBefore,
      bestMove: move.bestMove,
      playedMove: move.uci,
      evidence: details.evidence,
      createdAt: Date.now(),
    });
  }

  return events;
}

export function buildFallbackStrategyCards(events: StrategyEvent[], maxCards = 5): StrategyCoachCard[] {
  return groupEventsByTheme(events)
    .slice(0, maxCards)
    .map(({ theme, events: themeEvents }, index) => {
      const examples = themeEvents.slice(0, 3).map((event) => ({
        eventId: event.id,
        reviewId: event.reviewId,
        ply: event.ply,
        move: event.moveSan,
        evidence: event.evidence,
      }));
      const totalLoss = themeEvents.reduce((sum, event) => sum + event.evalLoss, 0);
      const worst = themeEvents[0];

      return {
        id: `fallback-${theme}-${index}`,
        theme,
        title: themeLabels[theme],
        summary: `${themeEvents.length} recurring moment${
          themeEvents.length === 1 ? "" : "s"
        } cost about ${totalLoss} centipawns. A key example is ${worst.moveSan}: ${worst.evidence}`,
        examples,
        trainingHabit: themeHabits[theme],
        reviewPrompt: `When reviewing ${themeLabels[theme].toLowerCase()}, ask: what changed after this move that my opponent could use?`,
        confidence: themeEvents.length >= 5 ? "high" : themeEvents.length >= 2 ? "medium" : "low",
        source: "fallback",
      };
    });
}

export function getStrategyStats(events: StrategyEvent[]) {
  const reviewIds = new Set(events.map((event) => event.reviewId));
  const totalLoss = events.reduce((sum, event) => sum + event.evalLoss, 0);
  return {
    games: reviewIds.size,
    events: events.length,
    totalLoss,
  };
}

export function getThemeLabel(theme: StrategyTheme) {
  return themeLabels[theme];
}

export function groupEventsByTheme(events: StrategyEvent[]) {
  const groups = new Map<StrategyTheme, StrategyEvent[]>();

  for (const event of events) {
    groups.set(event.theme, [...(groups.get(event.theme) ?? []), event]);
  }

  return [...groups.entries()]
    .map(([theme, themeEvents]) => ({
      theme,
      events: themeEvents.sort((left, right) => right.evalLoss - left.evalLoss),
      totalLoss: themeEvents.reduce((sum, event) => sum + event.evalLoss, 0),
    }))
    .sort((left, right) => right.totalLoss - left.totalLoss);
}

function detectTheme(move: MoveReview, phase: StrategyPhase): ThemeDetails {
  const before = new Chess(move.fenBefore);
  const after = new Chess(move.fenAfter);
  const bestMove = parseUciMove(before, move.bestMove);

  if (isObviousTacticalLoss(move, bestMove)) {
    return {
      theme: "tactics",
      evidence: `The engine preferred ${move.bestMove ?? "a forcing move"} while ${move.san} lost ${Math.round(
        move.centipawnLoss ?? 0,
      )}cp in a tactical position.`,
    };
  }

  if (phase === "endgame") {
    return detectEndgame(move, before, after);
  }

  const opening = detectOpeningDevelopment(move, before, after);
  if (opening) return opening;

  const kingSafety = detectKingSafety(move, before, after);
  if (kingSafety) return kingSafety;

  const pawnStructure = detectPawnStructure(move, before, after);
  if (pawnStructure) return pawnStructure;

  return detectPieceActivity(move, after);
}

function detectOpeningDevelopment(
  move: MoveReview,
  before: Chess,
  after: Chess,
): ThemeDetails | null {
  if (move.moveNumber > 12) return null;

  const queenMovedEarly = move.piece === "q" && move.moveNumber <= 8;
  if (queenMovedEarly) {
    return {
      theme: "opening_development",
      evidence: `${move.san} moved the queen early while development and king safety were still unfinished.`,
    };
  }

  const repeatedPieceMove = move.piece !== "p" && countMovedMinorPieces(after, move.color) < 3 && move.moveNumber <= 10;
  if (repeatedPieceMove) {
    return {
      theme: "opening_development",
      evidence: `${move.san} moved a piece before enough minor pieces were developed.`,
    };
  }

  const tooManyPawnMoves = countPawnMoves(before, move.color) >= 4 && move.piece === "p" && move.moveNumber <= 10;
  if (tooManyPawnMoves) {
    return {
      theme: "opening_development",
      evidence: `${move.san} added another early pawn move before completing development.`,
    };
  }

  return null;
}

function detectKingSafety(move: MoveReview, before: Chess, after: Chess): ThemeDetails | null {
  const mover = move.color;
  const uncastled = !isKingCastled(after, mover);
  const centerOpen = isCenterOpen(after);

  if (move.moveNumber >= 8 && uncastled && centerOpen) {
    return {
      theme: "king_safety",
      evidence: `${move.san} left the king uncastled while central files were open or unstable.`,
    };
  }

  if (isCastledPawnShieldWeakened(before, after, mover)) {
    return {
      theme: "king_safety",
      evidence: `${move.san} weakened pawns near the castled king and the evaluation dropped.`,
    };
  }

  return null;
}

function detectPawnStructure(move: MoveReview, before: Chess, after: Chess): ThemeDetails | null {
  if (move.piece !== "p") return null;

  const beforeWeaknesses = countPawnWeaknesses(before, move.color);
  const afterWeaknesses = countPawnWeaknesses(after, move.color);

  if (afterWeaknesses > beforeWeaknesses) {
    return {
      theme: "pawn_structure",
      evidence: `${move.san} created a new pawn weakness while losing evaluation.`,
    };
  }

  return null;
}

function detectPieceActivity(move: MoveReview, after: Chess): ThemeDetails {
  const undeveloped = countUndevelopedMinorPieces(after, move.color);

  if (move.moveNumber >= 10 && undeveloped > 0) {
    return {
      theme: "piece_activity",
      evidence: `${move.san} did not solve the ${undeveloped} undeveloped minor piece${
        undeveloped === 1 ? "" : "s"
      } still limiting the position.`,
    };
  }

  return {
    theme: "piece_activity",
    evidence: `${move.san} lost evaluation without improving the activity of the pieces enough.`,
  };
}

function detectEndgame(move: MoveReview, before: Chess, after: Chess): ThemeDetails {
  const beforeKingMobility = kingMobility(before, move.color);
  const afterKingMobility = kingMobility(after, move.color);

  if (afterKingMobility <= beforeKingMobility && move.piece !== "k") {
    return {
      theme: "endgame",
      evidence: `${move.san} left the king passive in a simplified position.`,
    };
  }

  return {
    theme: "endgame",
    evidence: `${move.san} lost evaluation in a simplified position where activity and pawn timing mattered.`,
  };
}

function isObviousTacticalLoss(move: MoveReview, bestMove: ReturnType<typeof parseUciMove>) {
  if ((move.centipawnLoss ?? 0) < 90) return false;
  if (move.captured || move.san.includes("+") || move.san.includes("#")) return true;
  if (!bestMove) return false;
  return Boolean(bestMove.captured || bestMove.san.includes("+") || bestMove.san.includes("#"));
}

function getPhase(move: MoveReview): StrategyPhase {
  if (move.moveNumber <= 10) return "opening";
  if (getMaterialCount(new Chess(move.fenAfter)) <= 2600) return "endgame";
  return "middlegame";
}

function getSeverity(evalLoss: number): StrategySeverity {
  if (evalLoss >= 180) return "blunder";
  if (evalLoss >= 80) return "mistake";
  if (evalLoss >= 40) return "inaccuracy";
  return "note";
}

function parseUciMove(chess: Chess, uci?: string) {
  if (!uci || uci.length < 4) return null;

  try {
    return chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.slice(4, 5) || undefined,
    });
  } catch {
    return null;
  }
}

function getMaterialCount(chess: Chess) {
  const values: Record<PieceSymbol, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
  let total = 0;

  for (const row of chess.board()) {
    for (const piece of row) {
      if (piece) total += values[piece.type];
    }
  }

  return total;
}

function countMovedMinorPieces(chess: Chess, color: Color) {
  const startingSquares = color === "w" ? ["b1", "g1", "c1", "f1"] : ["b8", "g8", "c8", "f8"];
  return startingSquares.filter((square) => {
    const piece = chess.get(square as never);
    return !piece || piece.color !== color || !["n", "b"].includes(piece.type);
  }).length;
}

function countUndevelopedMinorPieces(chess: Chess, color: Color) {
  const startingSquares = color === "w" ? ["b1", "g1", "c1", "f1"] : ["b8", "g8", "c8", "f8"];
  return startingSquares.filter((square) => {
    const piece = chess.get(square as never);
    return piece?.color === color && ["n", "b"].includes(piece.type);
  }).length;
}

function countPawnMoves(chess: Chess, color: Color) {
  const startRank = color === "w" ? "2" : "7";
  let moved = 0;

  for (const file of "abcdefgh") {
    const piece = chess.get(`${file}${startRank}` as never);
    if (!piece || piece.color !== color || piece.type !== "p") moved += 1;
  }

  return moved;
}

function isKingCastled(chess: Chess, color: Color) {
  const kingSquares = color === "w" ? ["g1", "c1"] : ["g8", "c8"];
  return kingSquares.some((square) => {
    const piece = chess.get(square as never);
    return piece?.color === color && piece.type === "k";
  });
}

function isCenterOpen(chess: Chess) {
  return ["d4", "d5", "e4", "e5"].some((square) => !chess.get(square as never));
}

function isCastledPawnShieldWeakened(before: Chess, after: Chess, color: Color) {
  if (!isKingCastled(before, color)) return false;

  const kingSquare = findKingSquare(before, color);
  if (!kingSquare) return false;

  const kingside = kingSquare[0] === "g";
  const files = kingside ? ["f", "g", "h"] : ["a", "b", "c"];
  const rank = color === "w" ? "2" : "7";
  const beforeCount = files.filter((file) => before.get(`${file}${rank}` as never)?.type === "p").length;
  const afterCount = files.filter((file) => after.get(`${file}${rank}` as never)?.type === "p").length;

  return afterCount < beforeCount;
}

function findKingSquare(chess: Chess, color: Color) {
  for (const file of "abcdefgh") {
    for (const rank of "12345678") {
      const square = `${file}${rank}`;
      const piece = chess.get(square as never);
      if (piece?.color === color && piece.type === "k") return square;
    }
  }

  return null;
}

function countPawnWeaknesses(chess: Chess, color: Color) {
  const pawnsByFile = new Map<string, number>();

  for (const file of "abcdefgh") {
    pawnsByFile.set(file, 0);
    for (const rank of "12345678") {
      const piece = chess.get(`${file}${rank}` as never);
      if (piece?.color === color && piece.type === "p") {
        pawnsByFile.set(file, (pawnsByFile.get(file) ?? 0) + 1);
      }
    }
  }

  let weaknesses = 0;
  const files = [..."abcdefgh"];

  for (let index = 0; index < files.length; index += 1) {
    const count = pawnsByFile.get(files[index]) ?? 0;
    if (count > 1) weaknesses += count - 1;
    if (count > 0) {
      const left = index > 0 ? pawnsByFile.get(files[index - 1]) ?? 0 : 0;
      const right = index < files.length - 1 ? pawnsByFile.get(files[index + 1]) ?? 0 : 0;
      if (left + right === 0) weaknesses += 1;
    }
  }

  return weaknesses;
}

function kingMobility(chess: Chess, color: Color) {
  const kingSquare = findKingSquare(chess, color);
  if (!kingSquare || chess.turn() !== color) return 0;
  return chess.moves({ square: kingSquare as never }).length;
}
