import engineLiteSingleUrl from "stockfish/bin/stockfish-18-lite-single.js?url";
import wasmLiteSingleUrl from "stockfish/bin/stockfish-18-lite-single.wasm?url";
import { scoreToWhiteCentipawns } from "../classify";
import type { EngineAnalysis, EngineLine, EngineScore } from "../types";

type WorkerRequest =
  | {
      type: "analyze";
      id: number;
      fen: string;
      depth: number;
      multiPv: number;
      searchMoves?: string[];
    }
  | {
      type: "cancel";
      id: number;
    };

type WorkerResponse =
  | {
      type: "ready";
      profile: string;
    }
  | {
      type: "result";
      id: number;
      result: EngineAnalysis;
    }
  | {
      type: "error";
      id: number;
      message: string;
    };

const ctx = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse) => void;
};
const engineProfile = "Stockfish 18 lite single-threaded WASM";
const engineScriptUrl = `${engineLiteSingleUrl}#${encodeURIComponent(wasmLiteSingleUrl)}`;
let engine: Worker | null = null;
let bootPromise: Promise<void> | null = null;
let activeJob: {
  id: number;
  fen: string;
  depth: number;
  lines: Map<number, EngineLine>;
  cancelled: boolean;
} | null = null;
let pendingTokens: Array<{
  test: (line: string) => boolean;
  resolve: () => void;
  reject: (reason: Error) => void;
  timer: number;
}> = [];

ctx.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;

  if (request.type === "cancel") {
    if (activeJob?.id === request.id) {
      activeJob.cancelled = true;
      engine?.postMessage("stop");
    }
    return;
  }

  analyze(request).catch((error: unknown) => {
    post({
      type: "error",
      id: request.id,
      message: error instanceof Error ? error.message : "Stockfish analysis failed.",
    });
  });
};

async function analyze(request: Extract<WorkerRequest, { type: "analyze" }>) {
  await bootEngine();

  activeJob = {
    id: request.id,
    fen: request.fen,
    depth: request.depth,
    lines: new Map(),
    cancelled: false,
  };

  send(`setoption name MultiPV value ${Math.max(1, request.multiPv)}`);
  await waitFor((line) => line === "readyok", "Stockfish did not become ready.", () =>
    send("isready"),
  );
  send(`position fen ${request.fen}`);

  const searchMoves = request.searchMoves?.length
    ? ` searchmoves ${request.searchMoves.join(" ")}`
    : "";
  send(`go depth ${request.depth}${searchMoves}`);
}

function bootEngine() {
  if (bootPromise) return bootPromise;

  bootPromise = new Promise((resolve, reject) => {
    engine = new Worker(engineScriptUrl);
    engine.onerror = () => reject(new Error("Stockfish worker could not start."));
    engine.onmessage = (event: MessageEvent<string>) => handleEngineLine(String(event.data));

    waitFor((line) => line === "uciok", "Stockfish did not complete UCI startup.", () =>
      send("uci"),
    )
      .then(() =>
        waitFor((line) => line === "readyok", "Stockfish did not become ready.", () =>
          send("isready"),
        ),
      )
      .then(() => {
        post({ type: "ready", profile: engineProfile });
        resolve();
      })
      .catch(reject);
  });

  return bootPromise;
}

function handleEngineLine(line: string) {
  for (const waiter of [...pendingTokens]) {
    if (!waiter.test(line)) continue;
    clearTimeout(waiter.timer);
    pendingTokens = pendingTokens.filter((token) => token !== waiter);
    waiter.resolve();
  }

  if (!activeJob) return;

  if (line.startsWith("info ")) {
    const parsed = parseInfoLine(line, activeJob.fen);
    if (parsed) activeJob.lines.set(parsed.multipv, parsed);
    return;
  }

  if (line.startsWith("bestmove ")) {
    const bestMove = line.split(/\s+/)[1] ?? "";
    const job = activeJob;
    activeJob = null;

    if (job.cancelled) {
      post({
        type: "error",
        id: job.id,
        message: "Analysis was cancelled.",
      });
      return;
    }

    post({
      type: "result",
      id: job.id,
      result: {
        fen: job.fen,
        depth: job.depth,
        bestMove,
        lines: [...job.lines.values()].sort((left, right) => left.multipv - right.multipv),
      },
    });
  }
}

function parseInfoLine(line: string, fen: string): EngineLine | null {
  const depth = Number(line.match(/\bdepth\s+(\d+)/)?.[1] ?? 0);
  const multipv = Number(line.match(/\bmultipv\s+(\d+)/)?.[1] ?? 1);
  const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
  const pv = line.match(/\bpv\s+(.+)$/)?.[1]?.trim().split(/\s+/) ?? [];

  if (!scoreMatch || pv.length === 0) return null;

  const score: EngineScore =
    scoreMatch[1] === "mate"
      ? { type: "mate", value: Number(scoreMatch[2]) }
      : { type: "cp", value: Number(scoreMatch[2]) };

  return {
    multipv,
    depth,
    score,
    whiteCentipawns: scoreToWhiteCentipawns(score, fen),
    pv,
  };
}

function waitFor(test: (line: string) => boolean, message: string, beforeWait?: () => void) {
  return new Promise<void>((resolve, reject) => {
    const token = {
      test,
      resolve,
      reject,
      timer: setTimeout(() => {
        pendingTokens = pendingTokens.filter((pending) => pending !== token);
        reject(new Error(message));
      }, 15_000),
    };

    pendingTokens.push(token);
    beforeWait?.();
  });
}

function send(command: string) {
  engine?.postMessage(command);
}

function post(message: WorkerResponse) {
  ctx.postMessage(message);
}
