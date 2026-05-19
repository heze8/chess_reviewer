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
  playerColor: "white" | "black";
  result: string;
  opponent: string;
  timeControl: string;
  playedAt: string;
  pgn: string;
};

export type StrategyTheme =
  | "opening_development"
  | "king_safety"
  | "piece_activity"
  | "pawn_structure"
  | "tactics"
  | "endgame";

export type StrategyPhase = "opening" | "middlegame" | "endgame";

export type StrategySeverity = "note" | "inaccuracy" | "mistake" | "blunder";

export type StrategyEvent = {
  id: string;
  profileId: string;
  reviewId: string;
  gameTitle: string;
  ply: number;
  moveNumber: number;
  moveSan: string;
  color: Color;
  phase: StrategyPhase;
  theme: StrategyTheme;
  severity: StrategySeverity;
  evalLoss: number;
  fen: string;
  bestMove?: string;
  playedMove: string;
  evidence: string;
  createdAt: number;
};

export type StrategyCoachExample = {
  eventId: string;
  reviewId: string;
  ply: number;
  move: string;
  evidence: string;
};

export type StrategyCoachCard = {
  id: string;
  theme: StrategyTheme;
  title: string;
  summary: string;
  examples: StrategyCoachExample[];
  trainingHabit: string;
  reviewPrompt: string;
  confidence: "low" | "medium" | "high";
  source: "llm" | "fallback";
};
