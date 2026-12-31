import type { PostWorkChoice } from "./schedule";

export interface DailyRecord {
  choice: PostWorkChoice;
  decidedAt: number;
}

/** Daily post-work decisions keyed by local calendar date, e.g. "2026-12-31". */
export type Records = Record<string, DailyRecord>;

const pad2 = (value: number) => String(value).padStart(2, "0");

export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function isChoice(value: unknown): value is PostWorkChoice {
  return value === "overtime" || value === "off";
}

/** Keep only well-formed entries so a corrupted store file cannot break the clock. */
export function normalizeRecords(raw: unknown): Records {
  const records: Records = {};
  if (typeof raw !== "object" || raw === null) return records;
  for (const [dateKey, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { choice, decidedAt } = entry as Partial<DailyRecord>;
    if (isChoice(choice) && typeof decidedAt === "number" && Number.isFinite(decidedAt)) {
      records[dateKey] = { choice, decidedAt };
    }
  }
  return records;
}

export function choiceForDate(records: Records, dateKey: string): PostWorkChoice | null {
  return records[dateKey]?.choice ?? null;
}

export function withChoice(records: Records, dateKey: string, choice: PostWorkChoice, decidedAt: number): Records {
  return { ...records, [dateKey]: { choice, decidedAt } };
}
