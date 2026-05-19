import type { ReviewData, StrategyCoachCard, StrategyEvent } from "./types";

const DB_NAME = "chess-reviewer-strategy";
const DB_VERSION = 1;
const GAMES_STORE = "games";
const EVENTS_STORE = "events";
const CARDS_STORE = "coachCards";

export type StrategyProfileKey = {
  username?: string;
  source?: "chesscom" | "lichess";
  version: string;
};

export async function saveStrategyGame(review: ReviewData, events: StrategyEvent[], profileId?: string) {
  const db = await openStrategyDb();
  const existingEvents = await readAll<StrategyEvent>(db, EVENTS_STORE);
  const profileIds = new Set(events.map((event) => event.profileId));
  if (profileId) profileIds.add(profileId);
  const transaction = db.transaction([GAMES_STORE, EVENTS_STORE], "readwrite");

  transaction.objectStore(GAMES_STORE).put(
    {
      id: review.id,
      title: `${review.headers.White ?? "White"} vs ${review.headers.Black ?? "Black"}`,
      playedAt: review.headers.Date ?? "unknown",
      updatedAt: Date.now(),
    },
    review.id,
  );

  const eventsStore = transaction.objectStore(EVENTS_STORE);
  for (const event of existingEvents) {
    if (event.reviewId === review.id && profileIds.has(event.profileId)) eventsStore.delete(event.id);
  }

  for (const event of events) {
    eventsStore.put(event, event.id);
  }

  await waitForTransaction(transaction, "Could not save strategy profile.");
}

export async function readStrategyEvents(profileId?: string) {
  const db = await openStrategyDb();
  const events = await readAll<StrategyEvent>(db, EVENTS_STORE);
  return profileId ? events.filter((event) => event.profileId === profileId) : events;
}

export async function readStrategyCards(key: StrategyProfileKey) {
  const db = await openStrategyDb();
  return new Promise<StrategyCoachCard[] | null>((resolve, reject) => {
    const request = db.transaction(CARDS_STORE, "readonly").objectStore(CARDS_STORE).get(toCardKey(key));
    request.onsuccess = () => resolve((request.result as StrategyCoachCard[] | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error("Could not read strategy cards."));
  });
}

export async function writeStrategyCards(key: StrategyProfileKey, cards: StrategyCoachCard[]) {
  const db = await openStrategyDb();
  return new Promise<void>((resolve, reject) => {
    const request = db.transaction(CARDS_STORE, "readwrite").objectStore(CARDS_STORE).put(cards, toCardKey(key));
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not save strategy cards."));
  });
}

function readAll<T>(db: IDBDatabase, storeName: string) {
  return new Promise<T[]>((resolve, reject) => {
    const request = db.transaction(storeName, "readonly").objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(request.error ?? new Error(`Could not read ${storeName}.`));
  });
}

function toCardKey(key: StrategyProfileKey) {
  return `${key.version}:${key.source ?? "local"}:${key.username?.trim().toLowerCase() || "anonymous"}`;
}

function waitForTransaction(transaction: IDBTransaction, message: string) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error(message));
    transaction.onabort = () => reject(transaction.error ?? new Error(message));
  });
}

function openStrategyDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(GAMES_STORE)) db.createObjectStore(GAMES_STORE);
      if (!db.objectStoreNames.contains(EVENTS_STORE)) db.createObjectStore(EVENTS_STORE);
      if (!db.objectStoreNames.contains(CARDS_STORE)) db.createObjectStore(CARDS_STORE);
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open strategy profile."));
  });
}
