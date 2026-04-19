import type { EngineAnalysis } from "../types";

type AnalyzeRequest = {
  fen: string;
  depth: number;
  multiPv?: number;
  searchMoves?: string[];
  signal?: AbortSignal;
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

type QueuedJob = {
  id: number;
  request: Required<Omit<AnalyzeRequest, "signal">>;
  signal?: AbortSignal;
  resolve: (result: EngineAnalysis) => void;
  reject: (reason: Error) => void;
};

export class StockfishClient {
  private worker = new Worker(new URL("./stockfish.worker.ts", import.meta.url), {
    type: "module",
  });

  private queue: QueuedJob[] = [];
  private activeJob: QueuedJob | null = null;
  private nextId = 1;
  private profile = "Stockfish starting";

  constructor() {
    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;

      if (message.type === "ready") {
        this.profile = message.profile;
        return;
      }

      if (!this.activeJob || this.activeJob.id !== message.id) return;

      const job = this.activeJob;
      this.activeJob = null;

      if (message.type === "result") {
        job.resolve(message.result);
      } else {
        job.reject(new Error(message.message));
      }

      this.runNext();
    };

    this.worker.onerror = () => {
      const error = new Error("Stockfish worker crashed.");
      this.activeJob?.reject(error);
      this.queue.forEach((job) => job.reject(error));
      this.activeJob = null;
      this.queue = [];
    };
  }

  analyze(request: AnalyzeRequest) {
    const id = this.nextId;
    this.nextId += 1;

    return new Promise<EngineAnalysis>((resolve, reject) => {
      if (request.signal?.aborted) {
        reject(new Error("Analysis was cancelled."));
        return;
      }

      const job: QueuedJob = {
        id,
        request: {
          fen: request.fen,
          depth: request.depth,
          multiPv: request.multiPv ?? 1,
          searchMoves: request.searchMoves ?? [],
        },
        signal: request.signal,
        resolve,
        reject,
      };

      const abort = () => {
        if (this.activeJob?.id === id) {
          this.worker.postMessage({ type: "cancel", id });
          return;
        }

        this.queue = this.queue.filter((queued) => queued.id !== id);
        reject(new Error("Analysis was cancelled."));
      };

      request.signal?.addEventListener("abort", abort, { once: true });
      this.queue.push(job);
      this.runNext();
    });
  }

  getProfile() {
    return this.profile;
  }

  terminate() {
    this.worker.terminate();
    this.queue = [];
    this.activeJob = null;
  }

  private runNext() {
    if (this.activeJob) return;

    const next = this.queue.shift();
    if (!next) return;

    if (next.signal?.aborted) {
      next.reject(new Error("Analysis was cancelled."));
      this.runNext();
      return;
    }

    this.activeJob = next;
    this.worker.postMessage({
      type: "analyze",
      id: next.id,
      ...next.request,
    });
  }
}
