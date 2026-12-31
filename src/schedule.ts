export interface Schedule {
  workStart: string;
  workEnd: string;
  lunchEnabled: boolean;
  lunchStart: string;
  lunchEnd: string;
  /** Days of the week that are workdays. 0 = Sunday … 6 = Saturday. */
  workdays: number[];
}

export const DEFAULT_SCHEDULE: Schedule = {
  workStart: "09:30",
  workEnd: "18:30",
  lunchEnabled: true,
  lunchStart: "12:30",
  lunchEnd: "14:00",
  workdays: [1, 2, 3, 4, 5],
};

export type Phase = "off-day" | "before-work" | "working" | "lunch" | "overtime" | "off-work";

/** What the user picked after the workday ended: keep counting overtime, or stop counting. */
export type PostWorkChoice = "overtime" | "off";

export interface WorkdayState {
  phase: Phase;
  /** 0–1 share of today's effective working time that has elapsed. */
  progress: number;
  targetLabel: string;
  countdownText: string;
}

const SECONDS_PER_DAY = 24 * 60 * 60;
const DAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTime(value: string): boolean {
  return TIME_PATTERN.test(value);
}

function toSeconds(hhmm: string): number {
  const [hours, minutes] = hhmm.split(":").map(Number);
  return hours * 3600 + minutes * 60;
}

function minutesToTime(totalMinutes: number): string {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const hours = Math.floor(normalized / 60);
  const minutes = normalized % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** Move a "HH:MM" time by whole minutes, wrapping around midnight. */
export function shiftTime(hhmm: string, deltaMinutes: number): string {
  return minutesToTime(toSeconds(hhmm) / 60 + deltaMinutes);
}

/** Replace only the hour or minute part of a "HH:MM" time. */
export function replaceTimePart(hhmm: string, part: "hours" | "minutes", value: number): string {
  const [hours, minutes] = hhmm.split(":").map(Number);
  return part === "hours"
    ? `${String(value).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`
    : `${String(hours).padStart(2, "0")}:${String(value).padStart(2, "0")}`;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function formatDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const hours = String(Math.floor(secs / 3600)).padStart(2, "0");
  const minutes = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
  const seconds = String(secs % 60).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

function formatWithDays(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / SECONDS_PER_DAY);
  const rest = totalSeconds % SECONDS_PER_DAY;
  return days > 0 ? `${days}天 ${formatDuration(rest)}` : formatDuration(rest);
}

interface LunchWindow {
  start: number;
  end: number;
}

function lunchWindow(schedule: Schedule, start: number, end: number): LunchWindow | null {
  if (!schedule.lunchEnabled) return null;
  const lunchStart = Math.max(start, toSeconds(schedule.lunchStart));
  const lunchEnd = Math.min(end, toSeconds(schedule.lunchEnd));
  return lunchEnd > lunchStart ? { start: lunchStart, end: lunchEnd } : null;
}

export function evaluate(
  now: Date,
  schedule: Schedule,
  postWorkChoice: PostWorkChoice | null = null,
): WorkdayState {
  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const start = toSeconds(schedule.workStart);
  const end = toSeconds(schedule.workEnd);
  const today = now.getDay();

  if (!schedule.workdays.includes(today)) {
    return offDayState(nowSec, today, schedule, start);
  }
  if (nowSec < start) {
    return {
      phase: "before-work",
      progress: 0,
      targetLabel: "距上班",
      countdownText: formatDuration(start - nowSec),
    };
  }
  if (nowSec >= end) {
    if (postWorkChoice === "overtime") {
      return {
        phase: "overtime",
        progress: 1,
        targetLabel: "已加班",
        countdownText: formatDuration(nowSec - end),
      };
    }
    return { phase: "off-work", progress: 1, targetLabel: "已下班", countdownText: "--:--:--" };
  }

  const lunch = lunchWindow(schedule, start, end);
  const lunchLength = lunch ? lunch.end - lunch.start : 0;
  const totalWork = Math.max(end - start - lunchLength, 1);
  const breakTaken = lunch ? Math.max(0, Math.min(nowSec, lunch.end) - lunch.start) : 0;
  const worked = nowSec - start - breakTaken;
  const inLunch = lunch !== null && nowSec >= lunch.start && nowSec < lunch.end;

  return {
    phase: inLunch ? "lunch" : "working",
    progress: clamp01(worked / totalWork),
    targetLabel: "距下班",
    countdownText: formatDuration(end - nowSec),
  };
}

function offDayState(nowSec: number, today: number, schedule: Schedule, start: number): WorkdayState {
  for (let daysAhead = 1; daysAhead <= 7; daysAhead++) {
    const day = (today + daysAhead) % 7;
    if (!schedule.workdays.includes(day)) continue;
    const remaining = daysAhead * SECONDS_PER_DAY - nowSec + start;
    return {
      phase: "off-day",
      progress: 0,
      targetLabel: `距${DAY_NAMES[day]}上班`,
      countdownText: formatWithDays(remaining),
    };
  }
  return { phase: "off-day", progress: 0, targetLabel: "休息日", countdownText: "--:--:--" };
}

function isWeekday(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 6;
}

/** Turn whatever is in the store into a valid schedule, falling back to defaults field by field. */
export function normalizeSchedule(raw: unknown): Schedule {
  const defaults = (): Schedule => ({ ...DEFAULT_SCHEDULE, workdays: [...DEFAULT_SCHEDULE.workdays] });
  if (typeof raw !== "object" || raw === null) return defaults();

  const saved = raw as Record<string, unknown>;
  const pickTime = (key: keyof Schedule): string => {
    const value = saved[key];
    return typeof value === "string" && isValidTime(value) ? value : (DEFAULT_SCHEDULE[key] as string);
  };
  const workdays = Array.isArray(saved.workdays)
    ? [...new Set(saved.workdays.filter(isWeekday))].sort((a, b) => a - b)
    : [...DEFAULT_SCHEDULE.workdays];

  const candidate: Schedule = {
    workStart: pickTime("workStart"),
    workEnd: pickTime("workEnd"),
    lunchEnabled: typeof saved.lunchEnabled === "boolean" ? saved.lunchEnabled : DEFAULT_SCHEDULE.lunchEnabled,
    lunchStart: pickTime("lunchStart"),
    lunchEnd: pickTime("lunchEnd"),
    workdays,
  };
  return validateSchedule(candidate) === null ? candidate : defaults();
}

export function validateSchedule(candidate: Schedule): string | null {
  if (!isValidTime(candidate.workStart) || !isValidTime(candidate.workEnd)) {
    return "请填写有效的上下班时间";
  }
  const start = toSeconds(candidate.workStart);
  const end = toSeconds(candidate.workEnd);
  if (end <= start) {
    return "下班时间需要晚于上班时间";
  }
  if (candidate.lunchEnabled) {
    if (!isValidTime(candidate.lunchStart) || !isValidTime(candidate.lunchEnd)) {
      return "请填写有效的午休时间";
    }
    const lunchStart = toSeconds(candidate.lunchStart);
    const lunchEnd = toSeconds(candidate.lunchEnd);
    if (lunchEnd <= lunchStart) {
      return "午休结束需要晚于午休开始";
    }
    if (lunchStart < start || lunchEnd > end) {
      return "午休时间需要落在上班和下班时间之间";
    }
  }
  if (candidate.workdays.length === 0) {
    return "至少选择一个工作日";
  }
  return null;
}
