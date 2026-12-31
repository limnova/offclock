import {
  LogicalSize,
  PhysicalPosition,
  availableMonitors,
  currentMonitor,
  getCurrentWindow,
  primaryMonitor,
} from "@tauri-apps/api/window";
import { load, type Store } from "@tauri-apps/plugin-store";
import {
  DEFAULT_SCHEDULE,
  evaluate,
  isValidTime,
  validateSchedule,
  type Phase,
  type PostWorkChoice,
  type Schedule,
} from "./schedule";
import "./styles.css";

const CLOCK_SIZE = { width: 320, height: 184 };
const SETTINGS_SIZE = { width: 320, height: 320 };

const PHASE_LABELS: Record<Phase, string> = {
  "before-work": "待上班",
  working: "工作中",
  lunch: "午休中",
  overtime: "加班中",
  "off-work": "已下班",
  "off-day": "休息日",
};

interface DailyRecord {
  choice: PostWorkChoice;
  decidedAt: number;
}

const appWindow = getCurrentWindow();

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const clockCard = byId<HTMLElement>("clock-card");
const settingsView = byId<HTMLElement>("settings-view");
const statusText = byId("status-text");
const clockTime = byId("clock-time");
const clockSeconds = byId("clock-seconds");
const countdownLabel = byId("countdown-label");
const countdownValue = byId("countdown-value");
const postWorkActions = byId("post-work-actions");
const chooseOvertimeBtn = byId<HTMLButtonElement>("choose-overtime");
const chooseOffBtn = byId<HTMLButtonElement>("choose-off");
const progressFill = byId("progress-fill");
const workStartLabel = byId("work-start-label");
const workEndLabel = byId("work-end-label");
const formError = byId("form-error");

const inputWorkStart = byId<HTMLInputElement>("input-work-start");
const inputWorkEnd = byId<HTMLInputElement>("input-work-end");
const inputLunchEnabled = byId<HTMLInputElement>("input-lunch-enabled");
const inputLunchStart = byId<HTMLInputElement>("input-lunch-start");
const inputLunchEnd = byId<HTMLInputElement>("input-lunch-end");
const inputAlwaysOnTop = byId<HTMLInputElement>("input-always-on-top");
const dayChips = Array.from(document.querySelectorAll<HTMLButtonElement>(".day-chip"));

let schedule: Schedule = { ...DEFAULT_SCHEDULE };
let alwaysOnTop = true;
let store: Store;
let settingsOpen = false;
let clockPositionBeforeSettings: PhysicalPosition | null = null;
let records: Record<string, DailyRecord> = {};
let currentDateKey = "";
let postWorkChoice: PostWorkChoice | null = null;

const pad2 = (value: number) => String(value).padStart(2, "0");

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function sanitizeSchedule(raw: Partial<Schedule> | null | undefined): Schedule {
  const merged: Schedule = { ...DEFAULT_SCHEDULE, ...(raw ?? {}) };
  const workdays = Array.isArray(merged.workdays)
    ? merged.workdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    : DEFAULT_SCHEDULE.workdays;
  const candidate: Schedule = {
    workStart: isValidTime(merged.workStart) ? merged.workStart : DEFAULT_SCHEDULE.workStart,
    workEnd: isValidTime(merged.workEnd) ? merged.workEnd : DEFAULT_SCHEDULE.workEnd,
    lunchEnabled: Boolean(merged.lunchEnabled),
    lunchStart: isValidTime(merged.lunchStart) ? merged.lunchStart : DEFAULT_SCHEDULE.lunchStart,
    lunchEnd: isValidTime(merged.lunchEnd) ? merged.lunchEnd : DEFAULT_SCHEDULE.lunchEnd,
    workdays: [...new Set(workdays)].sort((a, b) => a - b),
  };
  return validateSchedule(candidate) === null ? candidate : { ...DEFAULT_SCHEDULE };
}

// ---------- Clock rendering ----------

function renderClock(): void {
  const now = new Date();
  const dateKey = localDateKey(now);
  if (dateKey !== currentDateKey) {
    currentDateKey = dateKey;
    postWorkChoice = records[dateKey]?.choice ?? null;
  }

  const state = evaluate(now, schedule, postWorkChoice);
  const afterWork = state.phase === "overtime" || state.phase === "off-work";
  clockCard.dataset.phase = state.phase;
  setText(clockTime, `${pad2(now.getHours())}:${pad2(now.getMinutes())}`);
  setText(clockSeconds, pad2(now.getSeconds()));
  setText(statusText, PHASE_LABELS[state.phase]);
  setText(countdownLabel, state.targetLabel);
  setText(countdownValue, state.phase === "overtime" ? `+${state.countdownText}` : state.countdownText);
  postWorkActions.classList.toggle("hidden", !afterWork);
  countdownValue.classList.toggle("hidden", state.phase === "off-work");
  chooseOvertimeBtn.classList.toggle("active", state.phase === "overtime");
  chooseOffBtn.classList.toggle("active", state.phase === "off-work" && postWorkChoice === "off");
  progressFill.style.width = `${(state.progress * 100).toFixed(1)}%`;
  setText(workStartLabel, schedule.workStart);
  setText(workEndLabel, schedule.workEnd);
}

function choosePostWork(choice: PostWorkChoice): void {
  postWorkChoice = choice;
  records[currentDateKey] = { choice, decidedAt: Date.now() };
  void store.set("records", records);
  renderClock();
}

// ---------- Settings form ----------

function syncLunchInputsDisabled(): void {
  inputLunchStart.disabled = !schedule.lunchEnabled;
  inputLunchEnd.disabled = !schedule.lunchEnabled;
}

function syncForm(): void {
  inputWorkStart.value = schedule.workStart;
  inputWorkEnd.value = schedule.workEnd;
  inputLunchEnabled.checked = schedule.lunchEnabled;
  inputLunchStart.value = schedule.lunchStart;
  inputLunchEnd.value = schedule.lunchEnd;
  syncLunchInputsDisabled();
  inputAlwaysOnTop.checked = alwaysOnTop;
  for (const chip of dayChips) {
    chip.classList.toggle("active", schedule.workdays.includes(Number(chip.dataset.day)));
  }
  formError.textContent = "";
}

function readForm(): Schedule {
  return {
    workStart: inputWorkStart.value,
    workEnd: inputWorkEnd.value,
    lunchEnabled: inputLunchEnabled.checked,
    lunchStart: inputLunchStart.value,
    lunchEnd: inputLunchEnd.value,
    workdays: dayChips.filter((chip) => chip.classList.contains("active")).map((chip) => Number(chip.dataset.day)),
  };
}

function applyForm(): void {
  const candidate = readForm();
  const problem = validateSchedule(candidate);
  if (problem) {
    formError.textContent = problem;
    return;
  }
  formError.textContent = "";
  schedule = candidate;
  syncLunchInputsDisabled();
  void store.set("schedule", schedule);
  renderClock();
}

function onDayChipClick(event: MouseEvent): void {
  const chip = event.currentTarget as HTMLButtonElement;
  const isActive = chip.classList.contains("active");
  const activeCount = dayChips.filter((c) => c.classList.contains("active")).length;
  if (isActive && activeCount === 1) return; // keep at least one workday
  chip.classList.toggle("active", !isActive);
  applyForm();
}

async function setSettingsOpen(open: boolean): Promise<void> {
  if (settingsOpen === open) return;
  settingsOpen = open;
  if (open) {
    syncForm();
    clockPositionBeforeSettings = await appWindow.outerPosition();
  }
  clockCard.classList.toggle("hidden", open);
  settingsView.classList.toggle("hidden", !open);
  const size = open ? SETTINGS_SIZE : CLOCK_SIZE;
  await appWindow.setSize(new LogicalSize(size.width, size.height));
  if (open) {
    await keepSettingsOnScreen();
  } else if (clockPositionBeforeSettings) {
    await appWindow.setPosition(clockPositionBeforeSettings);
    clockPositionBeforeSettings = null;
  }
}

/** The settings panel is taller than the clock; if it would run off the bottom, grow upward. */
async function keepSettingsOnScreen(): Promise<void> {
  if (!clockPositionBeforeSettings) return;
  const monitor = await currentMonitor();
  if (!monitor) return;
  const scale = await appWindow.scaleFactor();
  const settingsHeight = Math.round(SETTINGS_SIZE.height * scale);
  const monitorBottom = monitor.position.y + monitor.size.height;
  if (clockPositionBeforeSettings.y + settingsHeight <= monitorBottom) return;
  const clockBottom = clockPositionBeforeSettings.y + Math.round(CLOCK_SIZE.height * scale);
  const y = Math.max(monitor.position.y, clockBottom - settingsHeight);
  await appWindow.setPosition(new PhysicalPosition(clockPositionBeforeSettings.x, y));
}

// ---------- Window ----------

async function restorePosition(): Promise<void> {
  const position = await store.get<{ x: number; y: number }>("position");
  if (position) {
    const monitors = await availableMonitors();
    const onScreen = monitors.some(
      (monitor) =>
        position.x >= monitor.position.x - 40 &&
        position.x <= monitor.position.x + monitor.size.width - 40 &&
        position.y >= monitor.position.y &&
        position.y <= monitor.position.y + monitor.size.height - 40,
    );
    if (onScreen) {
      await appWindow.setPosition(new PhysicalPosition(position.x, position.y));
      return;
    }
  }
  await moveToBottomRight();
}

/** First launch (or a position that no longer fits): tuck the widget near the bottom-right corner. */
async function moveToBottomRight(): Promise<void> {
  const monitor = (await currentMonitor()) ?? (await primaryMonitor());
  if (!monitor) return;
  const scale = await appWindow.scaleFactor();
  const size = await appWindow.outerSize();
  const margin = 24 * scale;
  const taskbarAllowance = 72 * scale;
  const x = Math.round(monitor.position.x + monitor.size.width - size.width - margin);
  const y = Math.round(monitor.position.y + monitor.size.height - size.height - margin - taskbarAllowance);
  await appWindow.setPosition(new PhysicalPosition(x, y));
}

async function main(): Promise<void> {
  store = await load("store.json", { autoSave: 200 });

  schedule = sanitizeSchedule(await store.get<Partial<Schedule>>("schedule"));
  alwaysOnTop = (await store.get<boolean>("alwaysOnTop")) ?? true;
  records = (await store.get<Record<string, DailyRecord>>("records")) ?? {};
  await appWindow.setAlwaysOnTop(alwaysOnTop);
  await restorePosition();
  await appWindow.show();

  let saveTimer: number | undefined;
  await appWindow.onMoved(({ payload }) => {
    if (settingsOpen) return; // temporary shifts while the settings panel is open are not the clock position
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      void store.set("position", { x: payload.x, y: payload.y });
    }, 300);
  });

  byId("open-settings").addEventListener("click", () => void setSettingsOpen(true));
  byId("close-settings").addEventListener("click", () => void setSettingsOpen(false));
  byId("quit-app").addEventListener("click", () => void appWindow.close());
  chooseOvertimeBtn.addEventListener("click", () => choosePostWork("overtime"));
  chooseOffBtn.addEventListener("click", () => choosePostWork("off"));

  for (const input of [inputWorkStart, inputWorkEnd, inputLunchStart, inputLunchEnd, inputLunchEnabled]) {
    input.addEventListener("change", applyForm);
  }
  inputAlwaysOnTop.addEventListener("change", async () => {
    alwaysOnTop = inputAlwaysOnTop.checked;
    await appWindow.setAlwaysOnTop(alwaysOnTop);
    void store.set("alwaysOnTop", alwaysOnTop);
  });
  for (const chip of dayChips) {
    chip.addEventListener("click", onDayChipClick);
  }

  renderClock();
  window.setInterval(renderClock, 250);
}

void main();
