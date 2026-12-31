import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_SCHEDULE,
  evaluate,
  normalizeSchedule,
  replaceTimePart,
  shiftTime,
  validateSchedule,
  type Schedule,
} from "../src/schedule.ts";

// 2026-12-31 is a Thursday. Defaults: 09:30–18:30, lunch 12:30–14:00, Mon–Fri.
const at = (y: number, m: number, d: number, hh: number, mm: number, ss = 0) =>
  new Date(y, m - 1, d, hh, mm, ss);

test("before work counts down to the start of the day", () => {
  const state = evaluate(at(2026, 12, 31, 8, 0), DEFAULT_SCHEDULE);
  assert.equal(state.phase, "before-work");
  assert.equal(state.targetLabel, "距上班");
  assert.equal(state.countdownText, "01:30:00");
  assert.equal(state.progress, 0);
});

test("working morning tracks progress and counts down to the end of the day", () => {
  const state = evaluate(at(2026, 12, 31, 10, 0), DEFAULT_SCHEDULE);
  assert.equal(state.phase, "working");
  assert.equal(state.targetLabel, "距下班");
  assert.equal(state.countdownText, "08:30:00");
  assert.ok(Math.abs(state.progress - 1800 / 27000) < 1e-9);
});

test("lunch freezes progress", () => {
  const state = evaluate(at(2026, 12, 31, 13, 0), DEFAULT_SCHEDULE);
  assert.equal(state.phase, "lunch");
  assert.equal(state.countdownText, "05:30:00");
  assert.ok(Math.abs(state.progress - 3 / 7.5) < 1e-9);
});

test("afternoon progress excludes lunch", () => {
  const state = evaluate(at(2026, 12, 31, 16, 0), DEFAULT_SCHEDULE);
  assert.equal(state.phase, "working");
  assert.ok(Math.abs(state.progress - 5 / 7.5) < 1e-9);
});

test("after the end time waits for a choice and does not count by default", () => {
  let state = evaluate(at(2026, 12, 31, 18, 30), DEFAULT_SCHEDULE);
  assert.equal(state.phase, "off-work");
  assert.equal(state.targetLabel, "已下班");
  assert.equal(state.countdownText, "--:--:--");
  assert.equal(state.progress, 1);

  state = evaluate(at(2026, 12, 31, 19, 30, 5), DEFAULT_SCHEDULE, "off");
  assert.equal(state.phase, "off-work");
  assert.equal(state.countdownText, "--:--:--");
});

test("choosing overtime counts up from the end time", () => {
  let state = evaluate(at(2026, 12, 31, 18, 30), DEFAULT_SCHEDULE, "overtime");
  assert.equal(state.phase, "overtime");
  assert.equal(state.targetLabel, "已加班");
  assert.equal(state.countdownText, "00:00:00");
  assert.equal(state.progress, 1);

  state = evaluate(at(2026, 12, 31, 19, 30, 5), DEFAULT_SCHEDULE, "overtime");
  assert.equal(state.countdownText, "01:00:05");
});

test("weekend counts down to the next workday", () => {
  // Saturday 2027-01-02 10:00 -> Monday 09:30 is 47h30m away
  const state = evaluate(at(2027, 1, 2, 10, 0), DEFAULT_SCHEDULE);
  assert.equal(state.phase, "off-day");
  assert.equal(state.targetLabel, "距周一上班");
  assert.equal(state.countdownText, "1天 23:30:00");
});

test("one second before work is still before-work", () => {
  const state = evaluate(at(2027, 1, 4, 9, 29, 59), DEFAULT_SCHEDULE);
  assert.equal(state.phase, "before-work");
  assert.equal(state.countdownText, "00:00:01");
});

test("disabling lunch counts the whole span as working time", () => {
  const schedule: Schedule = { ...DEFAULT_SCHEDULE, lunchEnabled: false };
  const state = evaluate(at(2026, 12, 31, 13, 0), schedule);
  assert.equal(state.phase, "working");
  assert.ok(Math.abs(state.progress - 3.5 / 9) < 1e-9);
});

test("normalizeSchedule falls back to defaults for missing or corrupted data", () => {
  assert.deepEqual(normalizeSchedule(undefined), DEFAULT_SCHEDULE);
  assert.deepEqual(normalizeSchedule(null), DEFAULT_SCHEDULE);
  assert.deepEqual(normalizeSchedule("garbage"), DEFAULT_SCHEDULE);
  assert.deepEqual(normalizeSchedule({ workStart: "9:30", workEnd: 123 }), DEFAULT_SCHEDULE);
  assert.deepEqual(normalizeSchedule({ ...DEFAULT_SCHEDULE, workEnd: "09:00" }), DEFAULT_SCHEDULE);
  assert.deepEqual(normalizeSchedule({ ...DEFAULT_SCHEDULE, workdays: [] }), DEFAULT_SCHEDULE);
});

test("normalizeSchedule merges valid fields and cleans workdays", () => {
  const normalized = normalizeSchedule({
    workStart: "10:00",
    workEnd: "19:00",
    lunchEnabled: false,
    lunchStart: "oops",
    lunchEnd: "14:30",
    workdays: [5, 1, 5, 9, -1, "3", 1.5, 3],
  });
  assert.deepEqual(normalized, {
    workStart: "10:00",
    workEnd: "19:00",
    lunchEnabled: false,
    lunchStart: DEFAULT_SCHEDULE.lunchStart,
    lunchEnd: "14:30",
    workdays: [1, 3, 5],
  });
});

test("shiftTime moves by minutes and wraps around midnight", () => {
  assert.equal(shiftTime("09:30", 15), "09:45");
  assert.equal(shiftTime("09:30", -15), "09:15");
  assert.equal(shiftTime("09:30", -120), "07:30");
  assert.equal(shiftTime("23:45", 15), "00:00");
  assert.equal(shiftTime("00:00", -15), "23:45");
  assert.equal(shiftTime("18:30", 30), "19:00");
});

test("replaceTimePart changes only the requested part", () => {
  assert.equal(replaceTimePart("09:30", "hours", 18), "18:30");
  assert.equal(replaceTimePart("09:30", "minutes", 5), "09:05");
  assert.equal(replaceTimePart("00:00", "hours", 23), "23:00");
  assert.equal(replaceTimePart("12:45", "minutes", 0), "12:00");
});

test("validation rejects impossible schedules", () => {
  assert.equal(validateSchedule(DEFAULT_SCHEDULE), null);
  assert.ok(validateSchedule({ ...DEFAULT_SCHEDULE, workEnd: "09:00" }));
  assert.ok(validateSchedule({ ...DEFAULT_SCHEDULE, lunchStart: "09:00" })?.includes("午休"));
  assert.ok(validateSchedule({ ...DEFAULT_SCHEDULE, lunchEnd: "19:00" })?.includes("午休"));
  assert.ok(validateSchedule({ ...DEFAULT_SCHEDULE, lunchEnd: "12:00" }));
  assert.ok(validateSchedule({ ...DEFAULT_SCHEDULE, workStart: "9:30" }));
  assert.ok(validateSchedule({ ...DEFAULT_SCHEDULE, workdays: [] }));
});
