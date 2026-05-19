import {
  buildFallbackStrategyCards,
  groupEventsByTheme,
  getThemeLabel,
  STRATEGY_PROFILE_VERSION,
} from "./strategy";
import type { StrategyCoachCard, StrategyEvent, StrategyTheme } from "./types";

const OPENAI_API_KEY_STORAGE = "chess-reviewer-openai-key";
export const DEFAULT_COACH_MODEL = "gpt-5-mini";

type LlmCoachCard = {
  theme: StrategyTheme;
  title: string;
  summary: string;
  exampleEventIds: string[];
  trainingHabit: string;
  reviewPrompt: string;
  confidence: "low" | "medium" | "high";
};

type OpenAIResponse = {
  output_text?: string;
  output?: Array<{
    content?: Array<{
      type?: string;
      text?: string;
      refusal?: string;
    }>;
  }>;
};

export function readOpenAiApiKey() {
  return localStorage.getItem(OPENAI_API_KEY_STORAGE) ?? "";
}

export function saveOpenAiApiKey(value: string) {
  const trimmed = value.trim();
  if (trimmed) {
    localStorage.setItem(OPENAI_API_KEY_STORAGE, trimmed);
  } else {
    localStorage.removeItem(OPENAI_API_KEY_STORAGE);
  }
}

export async function generateStrategyCoachCards(events: StrategyEvent[], apiKey: string) {
  if (!apiKey.trim()) {
    throw new Error("Add an OpenAI API key to generate LLM strategy coaching.");
  }

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey.trim()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: DEFAULT_COACH_MODEL,
      input: [
        {
          role: "system",
          content:
            "You are a chess strategy coach. Return grounded JSON only. Use the supplied strategy events as evidence and do not invent games, moves, or positions.",
        },
        {
          role: "user",
          content: JSON.stringify(buildCoachPayload(events)),
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "strategy_coach_cards",
          strict: true,
          schema: coachCardsSchema,
        },
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`OpenAI coach request failed (${response.status}).`);
  }

  const data = (await response.json()) as OpenAIResponse;
  const outputText = extractOutputText(data);
  if (!outputText) throw new Error("OpenAI did not return coach cards.");

  const parsed = JSON.parse(outputText) as { cards?: LlmCoachCard[] };
  const cards = parsed.cards ?? [];
  if (cards.length === 0) throw new Error("OpenAI returned no coach cards.");

  return cards.slice(0, 5).map((card, index) => toStrategyCoachCard(card, events, index));
}

export function buildDeterministicCoachCards(events: StrategyEvent[]) {
  return buildFallbackStrategyCards(events);
}

function buildCoachPayload(events: StrategyEvent[]) {
  const grouped = groupEventsByTheme(events).slice(0, 6);

  return {
    profileVersion: STRATEGY_PROFILE_VERSION,
    instruction:
      "Create 3 to 5 concise strategy cards. Prefer recurring strategic patterns over isolated tactics unless tactics are the dominant recurring issue.",
    themes: grouped.map((group) => ({
      theme: group.theme,
      label: getThemeLabel(group.theme),
      count: group.events.length,
      totalLoss: group.totalLoss,
      examples: group.events.slice(0, 5).map((event) => ({
        eventId: event.id,
        game: event.gameTitle,
        move: event.moveSan,
        phase: event.phase,
        severity: event.severity,
        evalLoss: event.evalLoss,
        playedMove: event.playedMove,
        bestMove: event.bestMove,
        fen: event.fen,
        evidence: event.evidence,
      })),
    })),
  };
}

function toStrategyCoachCard(card: LlmCoachCard, events: StrategyEvent[], index: number): StrategyCoachCard {
  const eventById = new Map(events.map((event) => [event.id, event]));
  const themeEvents = events.filter((event) => event.theme === card.theme).sort((left, right) => right.evalLoss - left.evalLoss);
  const selectedEvents = card.exampleEventIds
    .map((id) => eventById.get(id))
    .filter((event): event is StrategyEvent => Boolean(event))
    .slice(0, 3);
  const examples = (selectedEvents.length > 0 ? selectedEvents : themeEvents.slice(0, 3)).map((event) => ({
    eventId: event.id,
    reviewId: event.reviewId,
    ply: event.ply,
    move: event.moveSan,
    evidence: event.evidence,
  }));

  return {
    id: `llm-${card.theme}-${index}`,
    theme: card.theme,
    title: card.title,
    summary: card.summary,
    examples,
    trainingHabit: card.trainingHabit,
    reviewPrompt: card.reviewPrompt,
    confidence: card.confidence,
    source: "llm",
  };
}

function extractOutputText(response: OpenAIResponse) {
  if (response.output_text) return response.output_text;

  for (const output of response.output ?? []) {
    for (const content of output.content ?? []) {
      if (content.refusal) throw new Error(content.refusal);
      if (content.type === "output_text" && content.text) return content.text;
    }
  }

  return "";
}

const themeEnum: StrategyTheme[] = [
  "opening_development",
  "king_safety",
  "piece_activity",
  "pawn_structure",
  "tactics",
  "endgame",
];

const coachCardsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["cards"],
  properties: {
    cards: {
      type: "array",
      minItems: 3,
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "theme",
          "title",
          "summary",
          "exampleEventIds",
          "trainingHabit",
          "reviewPrompt",
          "confidence",
        ],
        properties: {
          theme: { type: "string", enum: themeEnum },
          title: { type: "string" },
          summary: { type: "string" },
          exampleEventIds: {
            type: "array",
            minItems: 1,
            maxItems: 3,
            items: { type: "string" },
          },
          trainingHabit: { type: "string" },
          reviewPrompt: { type: "string" },
          confidence: { type: "string", enum: ["low", "medium", "high"] },
        },
      },
    },
  },
};
