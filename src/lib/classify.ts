import type { EngineAnalysis, EngineScore, MoveReview } from "./types";

const MATE_CENTIPAWNS = 100_000;

export const classificationLabels = {
  pending: "Pending",
  book: "Book",
  forced: "Forced",
  best: "Best",
  brilliant: "Brilliant",
  great: "Great",
  excellent: "Excellent",
  good: "Good",
  inaccuracy: "Inaccuracy",
  mistake: "Mistake",
  blunder: "Blunder",
  error: "Engine error",
} satisfies Record<MoveReview["classification"], string>;

type ClassificationCopy = Pick<MoveReview, "title" | "explanation" | "lesson">;

export const coachCopy = {
  pending: {
    title: "Waiting for Stockfish",
    explanation: "The engine has not evaluated this move yet.",
    lesson: "Once the queue reaches this ply, the review will show the best move and the loss in centipawns.",
  },
  book: {
    title: "Opening book",
    explanation:
      "This move appears in a common opening line, so it is preserved as theory instead of graded like a calculation mistake.",
    lesson: "Know the plan behind the opening, not just the move order.",
  },
  forced: {
    title: "Only legal move",
    explanation: "There was only one legal move available, so the move is not scored as a decision.",
    lesson: "Forced positions are useful markers: review how the game reached the point where choices disappeared.",
  },
  best: {
    title: "Engine top choice",
    explanation:
      "Your move matches Stockfish's preferred move from this position and keeps the position on the best available path.",
    lesson: "When your move is best, ask what candidate-move habit helped you find it.",
  },
  brilliant: {
    title: "A sharp engine-approved sacrifice",
    explanation:
      "The move keeps the advantage while offering material or playing from a material deficit. That is the kind of resource worth saving for your pattern bank.",
    lesson: "Sacrifices work when the forcing line is concrete. Check the follow-up before trusting the spark.",
  },
  great: {
    title: "A hard move found",
    explanation:
      "Stockfish strongly prefers this move over the alternatives, and you found it without giving the opponent a practical escape.",
    lesson: "When several moves look natural, compare the opponent's best reply to each one.",
  },
  excellent: {
    title: "Nearly perfect",
    explanation:
      "The move is within a tiny margin of the engine choice. In practical play, this is the kind of decision that keeps pressure intact.",
    lesson: "Keep trusting candidate moves that meet the position's main tactical demand.",
  },
  good: {
    title: "A healthy practical move",
    explanation:
      "The move gives up only a small amount compared with Stockfish's top choice and keeps the game within the same strategic lane.",
    lesson: "Good moves usually improve a piece, reduce a weakness, or keep a forcing idea alive.",
  },
  inaccuracy: {
    title: "A small chance slipped",
    explanation:
      "The move is playable, but the engine sees a clearer continuation that would have kept more of the position's value.",
    lesson: "Before making the natural move, ask which forcing move changes the opponent's options.",
  },
  mistake: {
    title: "The position asked for more",
    explanation:
      "The move gives away a meaningful part of the position. There was a stronger resource available.",
    lesson: "Pause when the position is unstable: checks, captures, and threats deserve a second pass.",
  },
  blunder: {
    title: "A major swing",
    explanation:
      "The move changes the evaluation sharply. Look for a missed tactic, loose piece, exposed king, or failed recapture.",
    lesson: "Run a final blunder check: what can my opponent check, capture, or threaten immediately?",
  },
  error: {
    title: "Analysis unavailable",
    explanation: "The engine could not finish this move, so the app left it ungraded.",
    lesson: "Try the analysis again or lower the depth if the browser is struggling.",
  },
} satisfies Record<MoveReview["classification"], ClassificationCopy>;

export function classifyMove(
  move: MoveReview,
  before: EngineAnalysis,
  after: EngineAnalysis,
): MoveReview {
  if (move.isBook) {
    return {
      ...move,
      classification: "book",
      status: "analyzed",
      bestMove: before.bestMove,
      bestLine: before.lines[0]?.pv ?? [],
      evalBefore: roundPawns(before.lines[0]?.whiteCentipawns),
      evalAfter: roundPawns(after.lines[0]?.whiteCentipawns),
      centipawnLoss: 0,
      ...coachCopy.book,
    };
  }

  if (move.legalMoveCount <= 1) {
    return {
      ...move,
      classification: "forced",
      status: "analyzed",
      bestMove: before.bestMove,
      bestLine: before.lines[0]?.pv ?? [],
      evalBefore: roundPawns(before.lines[0]?.whiteCentipawns),
      evalAfter: roundPawns(after.lines[0]?.whiteCentipawns),
      centipawnLoss: 0,
      ...coachCopy.forced,
    };
  }

  const bestWhiteCp = before.lines[0]?.whiteCentipawns ?? 0;
  const playedWhiteCp = after.lines[0]?.whiteCentipawns ?? bestWhiteCp;
  const moverSign = move.color === "w" ? 1 : -1;
  const bestForMover = bestWhiteCp * moverSign;
  const playedForMover = playedWhiteCp * moverSign;
  const rawLoss = Math.max(0, bestForMover - playedForMover);
  const centipawnLoss = adjustWinningToWinningLoss(rawLoss, bestForMover, playedForMover);
  const secondBestGap = getSecondBestGap(before, moverSign);
  const isTopMove = normalizeUci(before.bestMove) === normalizeUci(move.uci);
  const classification = chooseClassification({
    centipawnLoss,
    isTopMove,
    secondBestGap,
    materialBefore: move.materialBefore,
    materialAfter: move.materialAfter,
  });

  return {
    ...move,
    classification,
    status: "analyzed",
    evalBefore: roundPawns(bestWhiteCp),
    evalAfter: roundPawns(playedWhiteCp),
    centipawnLoss: Math.round(rawLoss),
    bestMove: before.bestMove,
    bestLine: before.lines[0]?.pv ?? [],
    playedLine: after.lines[0]?.pv ?? [],
    ...coachCopy[classification],
  };
}

export function scoreToWhiteCentipawns(score: EngineScore, fen: string) {
  const sideToMove = fen.split(" ")[1] === "b" ? "b" : "w";
  const sideMultiplier = sideToMove === "w" ? 1 : -1;

  if (score.type === "mate") {
    const mateMagnitude = MATE_CENTIPAWNS - Math.min(Math.abs(score.value), 100) * 100;
    return Math.sign(score.value || 1) * mateMagnitude * sideMultiplier;
  }

  return score.value * sideMultiplier;
}

export function formatEval(value?: number) {
  if (value === undefined) return "...";
  if (Math.abs(value) > 900) return value > 0 ? "Mate for White" : "Mate for Black";
  if (value === 0) return "0.00";
  return value > 0 ? `+${value.toFixed(2)}` : value.toFixed(2);
}

export function formatCentipawnLoss(value?: number) {
  if (value === undefined) return "...";
  return `${Math.round(value)} cp`;
}

function chooseClassification(details: {
  centipawnLoss: number;
  isTopMove: boolean;
  secondBestGap: number;
  materialBefore: number;
  materialAfter: number;
}): MoveReview["classification"] {
  const isSacrifice = details.materialAfter <= details.materialBefore - 250;
  const materiallyDown = details.materialBefore <= -200;

  if (details.isTopMove) {
    if (
      details.secondBestGap >= 180 &&
      details.centipawnLoss <= 10 &&
      (isSacrifice || materiallyDown)
    ) {
      return "brilliant";
    }

    if (details.secondBestGap >= 130 && details.centipawnLoss <= 10) {
      return "great";
    }

    return "best";
  }

  if (details.centipawnLoss <= 10) return "excellent";
  if (details.centipawnLoss <= 25) return "good";
  if (details.centipawnLoss <= 80) return "inaccuracy";
  if (details.centipawnLoss <= 180) return "mistake";
  return "blunder";
}

function getSecondBestGap(analysis: EngineAnalysis, moverSign: 1 | -1) {
  const first = analysis.lines[0]?.whiteCentipawns;
  const second = analysis.lines[1]?.whiteCentipawns;

  if (first === undefined || second === undefined) return 0;
  return Math.max(0, (first - second) * moverSign);
}

function adjustWinningToWinningLoss(loss: number, bestForMover: number, playedForMover: number) {
  if (bestForMover >= 600 && playedForMover >= 450) {
    return Math.min(loss, 80);
  }

  if (bestForMover >= 350 && playedForMover >= 250) {
    return Math.min(loss, 180);
  }

  return loss;
}

function roundPawns(cp?: number) {
  if (cp === undefined) return undefined;
  if (Math.abs(cp) > 9000) return cp > 0 ? 999 : -999;
  return Number((cp / 100).toFixed(2));
}

function normalizeUci(uci?: string) {
  return (uci ?? "").trim().toLowerCase();
}
