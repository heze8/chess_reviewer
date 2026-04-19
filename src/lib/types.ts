import type { Color, PieceSymbol, Square } from "chess.js";

export type EngineScore =
  | {
      type: "cp";
      value: number;
    }
  | {
      type: "mate";
      value: number;
    };

export type EngineLine = {
  multipv: number;
  depth: number;
  score: EngineScore;
  whiteCentipawns: number;
  pv: string[];
};

export type EngineAnalysis = {
  fen: string;
  depth: number;
  bestMove: string;
  lines: EngineLine[];
};

export type Classification =
  | "pending"
  | "book"
  | "forced"
  | "best"
  | "brilliant"
  | "great"
  | "excellent"
  | "good"
  | "inaccuracy"
  | "mistake"
  | "blunder"
  | "error";

export type MoveAnalysisStatus = "pending" | "analyzing" | "analyzed" | "cached" | "error";

export type ParsedMove = {
  ply: number;
  moveNumber: number;
  color: Color;
  san: string;
  from: Square;
  to: Square;
  piece: PieceSymbol;
  captured?: PieceSymbol;
  promotion?: PieceSymbol;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  legalMoveCount: number;
  isBook: boolean;
  materialBefore: number;
  materialAfter: number;
};

export type MoveReview = ParsedMove & {
  classification: Classification;
  status: MoveAnalysisStatus;
  evalBefore?: number;
  evalAfter?: number;
  centipawnLoss?: number;
  bestMove?: string;
  bestLine?: string[];
  playedLine?: string[];
  title: string;
  explanation: string;
  lesson: string;
};

export type ReviewData = {
  id: string;
  headers: Record<string, string>;
  sourcePgn: string;
  normalizedPgn: string;
  moves: MoveReview[];
  positions: string[];
};

export type ImportedGameSummary = {
  id: string;
  source: "chesscom" | "lichess";
  white: string;
  black: string;
  result: string;
  opponent: string;
  timeControl: string;
  playedAt: string;
  pgn: string;
};
