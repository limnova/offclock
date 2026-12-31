import assert from "node:assert/strict";
import { test } from "node:test";
import {
  choiceForDate,
  localDateKey,
  normalizeRecords,
  withChoice,
  type Records,
} from "../src/records.ts";

test("localDateKey formats local dates with zero padding", () => {
  assert.equal(localDateKey(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(localDateKey(new Date(2026, 11, 31, 0, 0)), "2026-12-31");
});

test("choiceForDate returns the stored choice or null", () => {
  const records: Records = { "2026-12-31": { choice: "overtime", decidedAt: 1000 } };
  assert.equal(choiceForDate(records, "2026-12-31"), "overtime");
  assert.equal(choiceForDate(records, "2027-01-01"), null);
});

test("withChoice records a new day without mutating the original records", () => {
  const original: Records = { "2026-12-30": { choice: "off", decidedAt: 1 } };
  const updated = withChoice(original, "2026-12-31", "overtime", 2000);
  assert.deepEqual(updated, {
    "2026-12-30": { choice: "off", decidedAt: 1 },
    "2026-12-31": { choice: "overtime", decidedAt: 2000 },
  });
  assert.deepEqual(original, { "2026-12-30": { choice: "off", decidedAt: 1 } });

  const switched = withChoice(updated, "2026-12-31", "off", 3000);
  assert.equal(choiceForDate(switched, "2026-12-31"), "off");
  assert.equal(switched["2026-12-31"].decidedAt, 3000);
});

test("normalizeRecords keeps valid entries and drops malformed ones", () => {
  const normalized = normalizeRecords({
    "2026-12-31": { choice: "overtime", decidedAt: 1000 },
    "2027-01-01": { choice: "nap", decidedAt: 1000 },
    "2027-01-02": { choice: "off", decidedAt: "yesterday" },
    "2027-01-03": { choice: "off", decidedAt: Number.NaN },
    "2027-01-04": null,
    "2027-01-05": "off",
  });
  assert.deepEqual(normalized, { "2026-12-31": { choice: "overtime", decidedAt: 1000 } });
  assert.deepEqual(normalizeRecords(undefined), {});
  assert.deepEqual(normalizeRecords("garbage"), {});
  assert.deepEqual(normalizeRecords([1, 2, 3]), {});
});
