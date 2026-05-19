import type { ImportedGameSummary } from "./types";

type ChessComGame = {
  url?: string;
  pgn?: string;
  white?: {
    username?: string;
    result?: string;
  };
  black?: {
    username?: string;
    result?: string;
  };
  time_control?: string;
  end_time?: number;
};

type ChessComArchiveIndex = {
  archives?: string[];
};

type LichessGame = {
  id?: string;
  pgn?: string;
  createdAt?: number;
  speed?: string;
  perf?: string;
  winner?: "white" | "black";
  players?: {
    white?: {
      user?: {
        name?: string;
      };
    };
    black?: {
      user?: {
        name?: string;
      };
    };
  };
};

export function looksLikeGameUrl(value: string) {
  return /https?:\/\/(?:www\.)?(chess\.com|lichess\.org)\//i.test(value.trim());
}

export async function importFromText(value: string) {
  const trimmed = value.trim();

  if (!looksLikeGameUrl(trimmed)) return trimmed;

  if (/lichess\.org/i.test(trimmed)) {
    return fetchLichessUrl(trimmed);
  }

  return fetchChessComUrl(trimmed);
}

export async function listRecentGames(source: "chesscom" | "lichess", username: string) {
  const cleanUsername = username.trim();
  if (!cleanUsername) throw new Error("Enter a username first.");

  return source === "chesscom"
    ? listRecentChessComGames(cleanUsername)
    : listRecentLichessGames(cleanUsername);
}

async function fetchChessComUrl(url: string) {
  const id = url.match(/\/game\/(?:live|daily|computer)?\/?([a-z0-9-]+)/i)?.[1];
  if (!id) throw new Error("That Chess.com URL does not include a game id.");

  const game = await fetchJson<ChessComGame>(chessComApiUrl(`/pub/game/${id}`));
  if (!game.pgn) {
    throw new Error(
      "Chess.com did not return PGN for that game. Try importing by username if the game is public.",
    );
  }

  return game.pgn;
}

async function listRecentChessComGames(username: string) {
  const archiveIndex = await fetchJson<ChessComArchiveIndex>(
    chessComApiUrl(`/pub/player/${encodeURIComponent(username)}/games/archives`),
  );
  const archiveUrls = [...(archiveIndex.archives ?? [])].reverse().slice(0, 6);
  const summaries: ImportedGameSummary[] = [];

  for (const archiveUrl of archiveUrls) {
    if (summaries.length >= 20) break;
    const archive = await fetchJson<{ games?: ChessComGame[] }>(chessComApiUrl(archiveUrl));
    const games = [...(archive.games ?? [])].sort(
      (left, right) => (right.end_time ?? 0) - (left.end_time ?? 0),
    );

    for (const game of games) {
      if (!game.pgn) continue;
      summaries.push(toChessComSummary(game, username));
      if (summaries.length >= 20) break;
    }
  }

  if (summaries.length === 0) {
    throw new Error(`No public Chess.com games with PGN were found for ${username}.`);
  }

  return summaries;
}

async function fetchLichessUrl(url: string) {
  const id = parseLichessId(url);
  const game = await fetchJson<LichessGame>(
    `https://lichess.org/game/export/${encodeURIComponent(id)}?pgnInJson=true`,
    { Accept: "application/json" },
  );

  if (!game.pgn) throw new Error("Lichess did not return PGN for that game.");
  return game.pgn;
}

async function listRecentLichessGames(username: string) {
  const response = await fetch(
    `https://lichess.org/api/games/user/${encodeURIComponent(
      username,
    )}?max=20&pgnInJson=true&clocks=true&opening=true`,
    {
      headers: {
        Accept: "application/x-ndjson",
      },
    },
  );

  if (!response.ok) {
    throw new Error(`Lichess import failed (${response.status}).`);
  }

  const text = await response.text();
  return text
    .trim()
    .split(/\n+/)
    .filter(Boolean)
    .map((line) => toLichessSummary(JSON.parse(line) as LichessGame, username))
    .filter((game) => game.pgn)
    .slice(0, 20);
}

async function fetchJson<T>(url: string, headers?: HeadersInit) {
  let response: Response;

  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        ...headers,
      },
    });
  } catch {
    throw new Error(
      url.includes("chesscom-api")
        ? "Chess.com could not be reached through the local dev proxy."
        : "Import request could not reach the game service.",
    );
  }

  if (!response.ok) {
    throw new Error(`Import request failed (${response.status}).`);
  }

  return (await response.json()) as T;
}

function chessComApiUrl(pathOrUrl: string) {
  const url = pathOrUrl.startsWith("http") ? new URL(pathOrUrl) : null;
  const path = url ? url.pathname : pathOrUrl;

  return `/chesscom-api${path.startsWith("/") ? path : `/${path}`}`;
}

function parseLichessId(url: string) {
  const parsed = new URL(url);
  const segment = parsed.pathname.split("/").filter(Boolean)[0];

  if (!segment) throw new Error("That Lichess URL does not include a game id.");
  return segment.slice(0, 12);
}

function toChessComSummary(game: ChessComGame, username: string): ImportedGameSummary {
  const white = game.white?.username ?? "White";
  const black = game.black?.username ?? "Black";
  const userIsWhite = white.toLowerCase() === username.toLowerCase();
  const playerColor = userIsWhite ? "white" : "black";
  const result = userIsWhite ? game.white?.result : game.black?.result;

  return {
    id: game.url ?? `${white}-${black}-${game.end_time ?? Date.now()}`,
    source: "chesscom",
    white,
    black,
    playerColor,
    result: result ?? "*",
    opponent: userIsWhite ? black : white,
    timeControl: game.time_control ?? "unknown",
    playedAt: game.end_time ? formatDate(game.end_time * 1000) : "unknown date",
    pgn: game.pgn ?? "",
  };
}

function toLichessSummary(game: LichessGame, username: string): ImportedGameSummary {
  const white = game.players?.white?.user?.name ?? "White";
  const black = game.players?.black?.user?.name ?? "Black";
  const userIsWhite = white.toLowerCase() === username.toLowerCase();
  const playerColor = userIsWhite ? "white" : "black";
  const result = game.winner ? (game.winner === "white" ? "1-0" : "0-1") : "1/2-1/2";

  return {
    id: game.id ?? `${white}-${black}-${game.createdAt ?? Date.now()}`,
    source: "lichess",
    white,
    black,
    playerColor,
    result,
    opponent: userIsWhite ? black : white,
    timeControl: game.speed ?? game.perf ?? "unknown",
    playedAt: game.createdAt ? formatDate(game.createdAt) : "unknown date",
    pgn: game.pgn ?? "",
  };
}

function formatDate(timestamp: number) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(timestamp));
}
