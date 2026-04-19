import type { ReviewData } from "./types";

const DB_NAME = "chess-reviewer";
const STORE_NAME = "reviews";
const DB_VERSION = 1;
export const ANALYSIS_DEPTH = 8;
export const ANALYSIS_CACHE_VERSION = `stockfish18-lite-depth${ANALYSIS_DEPTH}-v1`;

export async function createAnalysisCacheKey(normalizedPgn: string) {
  return `${ANALYSIS_CACHE_VERSION}:${await hashText(normalizedPgn)}`;
}

export async function readCachedReview(key: string) {
  const db = await openDb();
  return new Promise<ReviewData | null>((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(key);
    request.onsuccess = () => resolve((request.result as ReviewData | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error("Could not read analysis cache."));
  });
}

export async function writeCachedReview(key: string, review: ReviewData) {
  const db = await openDb();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    const request = transaction.objectStore(STORE_NAME).put(review, key);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not write analysis cache."));
  });
}

async function hashText(value: string) {
  if (crypto.subtle) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return Math.abs(hash).toString(36);
}

function openDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open analysis cache."));
  });
}
