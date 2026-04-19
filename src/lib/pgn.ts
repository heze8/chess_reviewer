import { Chess, type Move, type PieceSymbol } from "chess.js";
import type { MoveReview, ParsedMove, ReviewData } from "./types";

export const samplePgn = `[Event "Opera Game"]
[Site "Paris"]
[Date "1858.??.??"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

const commonBookLines = [
  ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6"],
  ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3", "Nf6"],
  ["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6"],
  ["e4", "c5", "Nf3", "Nc6", "Bb5", "g6", "O-O", "Bg7"],
  ["d4", "d5", "c4", "e6", "Nc3", "Nf6", "Bg5", "Be7"],
  ["d4", "Nf6", "c4", "g6", "Nc3", "Bg7", "e4", "d6"],
  ["c4", "e5", "Nc3", "Nf6", "Nf3", "Nc6", "g3", "d5"],
  ["Nf3", "d5", "g3", "Nf6", "Bg2", "g6", "O-O", "Bg7"],
];

const pieceValues: Record<PieceSymbol, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 0,
};

export function parsePgn(pgn: string): ReviewData {
  const source = pgn.trim();

  if (!source) {
    throw new Error("Paste a PGN, game URL, or drop a .pgn file first.");
  }

  const normalizedPgn = normalizePgnForAnalysis(source);
  const loadedGame = new Chess();
  loadedGame.loadPgn(normalizedPgn, { strict: false });

  const sanMoves = loadedGame.history();
  if (sanMoves.length === 0) {
    throw new Error("No legal moves were found in that PGN.");
  }

  const replay = new Chess();
  const positions = [replay.fen()];
  const moves: MoveReview[] = sanMoves.map((san, index) => {
    const fenBefore = replay.fen();
    const legalMoveCount = replay.moves().length;
    const materialBefore = materialBalanceForMover(replay, replay.turn());
    const move = replay.move(san, { strict: false });

    if (!move) {
      throw new Error(`Could not replay move ${index + 1}: ${san}`);
    }

    const fenAfter = replay.fen();
    const materialAfter = materialBalanceForMover(replay, move.color);
    positions.push(fenAfter);

    return buildPendingMove(move, index, {
      fenBefore,
      fenAfter,
      legalMoveCount,
      materialBefore,
      materialAfter,
      isBook: isBookMove(sanMoves.slice(0, index + 1)),
    });
  });

  return {
    id: createReviewId(normalizedPgn),
    headers: loadedGame.getHeaders(),
    sourcePgn: source,
    normalizedPgn,
    moves,
    positions,
  };
}

export function normalizePgnForAnalysis(pgn: string) {
  const stripped = stripVariations(
    pgn
      .replace(/\{[^}]*\}/g, " ")
      .replace(/;[^\n\r]*/g, " ")
      .replace(/\$\d+/g, " "),
  );
  const headers: string[] = [];
  const moveLines: string[] = [];

  for (const line of stripped.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^\[[A-Za-z0-9_]+\s+".*"\]$/.test(trimmed)) {
      headers.push(trimmed);
      continue;
    }

    moveLines.push(trimmed);
  }

  const moves = moveLines.join(" ").replace(/\s+/g, " ").trim();
  return headers.length > 0 ? `${headers.join("\n")}\n\n${moves}`.trim() : moves;
}

export function formatMoveNumber(move: Pick<MoveReview, "moveNumber" | "color" | "san">) {
  return `${move.moveNumber}${move.color === "w" ? "." : "..."} ${move.san}`;
}

export function uciToSquares(uci?: string) {
  if (!uci || uci.length < 4) return null;
  return [uci.slice(0, 2), uci.slice(2, 4)] as const;
}

function stripVariations(source: string) {
  let depth = 0;
  let output = "";

  for (const char of source) {
    if (char === "(") {
      depth += 1;
      continue;
    }

    if (char === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }

    if (depth === 0) output += char;
  }

  return output;
}

function buildPendingMove(
  move: Move,
  plyIndex: number,
  details: Pick<
    ParsedMove,
    | "fenBefore"
    | "fenAfter"
    | "legalMoveCount"
    | "materialBefore"
    | "materialAfter"
    | "isBook"
  >,
): MoveReview {
  return {
    ply: plyIndex + 1,
    moveNumber: Math.ceil((plyIndex + 1) / 2),
    color: move.color,
    san: move.san,
    from: move.from,
    to: move.to,
    piece: move.piece,
    captured: move.captured,
    promotion: move.promotion,
    uci: `${move.from}${move.to}${move.promotion ?? ""}`,
    ...details,
    classification: details.isBook ? "book" : "pending",
    status: "pending",
    title: details.isBook ? "Opening book" : "Waiting for Stockfish",
    explanation: details.isBook
      ? "This move is part of a common opening pattern, so it is not treated as a review mistake."
      : "The engine will evaluate this move when it reaches this position.",
    lesson: details.isBook
      ? "Use book moves to reach playable middlegames, then start calculating on your own."
      : "Good review starts with evidence: best move, played move, and the change in evaluation.",
  };
}

function isBookMove(sanPrefix: string[]) {
  if (sanPrefix.length > 8) return false;
  return commonBookLines.some((line) =>
    sanPrefix.every((san, index) => normalizeSan(line[index]) === normalizeSan(san)),
  );
}

function normalizeSan(san?: string) {
  return (san ?? "").replace(/[+#?!]/g, "");
}

function materialBalanceForMover(chess: Chess, mover: "w" | "b") {
  let white = 0;
  let black = 0;

  for (const row of chess.board()) {
    for (const piece of row) {
      if (!piece) continue;
      if (piece.color === "w") {
        white += pieceValues[piece.type];
      } else {
        black += pieceValues[piece.type];
      }
    }
  }

  const whiteBalance = white - black;
  return mover === "w" ? whiteBalance : -whiteBalance;
}

function createReviewId(normalizedPgn: string) {
  let hash = 0;

  for (let index = 0; index < normalizedPgn.length; index += 1) {
    hash = (hash * 31 + normalizedPgn.charCodeAt(index)) | 0;
  }

  return `review-${Math.abs(hash).toString(36)}`;
}
