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
  normalizeSchedule,
  replaceTimePart,
  shiftTime,
  validateSchedule,
  type Phase,
  type PostWorkChoice,
  type Schedule,
} from "./schedule";
import {
  choiceForDate,
  localDateKey,
  normalizeRecords,
  withChoice,
  type Records,
} from "./records";
import "./styles.css";

const CLOCK_SIZE = { width: 320, height: 184 };
const SETTINGS_SIZE = { width: 320, height: 320 };
const POSITION_SAVE_DELAY = 300;

const PHASE_LABELS: Record<Phase, string> = {
  "before-work": "待上班",
  working: "工作中",
  lunch: "午休中",
  overtime: "加班中",
  "off-work": "已下班",
  "off-day": "休息日",
};

const appWindow = getCurrentWindow();

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const pad2 = (value: number) => String(value).padStart(2, "0");

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function setHidden(node: HTMLElement, hidden: boolean): void {
  node.classList.toggle("hidden", hidden);
}

function setPressed(button: HTMLElement, pressed: boolean): void {
  button.classList.toggle("active", pressed);
  const value = String(pressed);
  if (button.getAttribute("aria-pressed") !== value) button.setAttribute("aria-pressed", value);
}

function setWidth(node: HTMLElement, width: string): void {
  if (node.style.width !== width) node.style.width = width;
}

// ---------- Elements ----------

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

type TimeFieldKey = "workStart" | "workEnd" | "lunchStart" | "lunchEnd";

const TIME_FIELD_KEYS: TimeFieldKey[] = ["workStart", "workEnd", "lunchStart", "lunchEnd"];
const TIME_FIELD_TITLES: Record<TimeFieldKey, string> = {
  workStart: "上班时间",
  workEnd: "下班时间",
  lunchStart: "午休开始",
  lunchEnd: "午休结束",
};

function queryTimeField(key: TimeFieldKey): HTMLElement {
  const node = document.querySelector<HTMLElement>(`.time-field[data-field="${key}"]`);
  if (!node) throw new Error(`Missing time field ${key}`);
  return node;
}

const timeFields = Object.fromEntries(TIME_FIELD_KEYS.map((key) => [key, queryTimeField(key)])) as Record<
  TimeFieldKey,
  HTMLElement
>;

const inputLunchEnabled = byId<HTMLInputElement>("input-lunch-enabled");
const inputAlwaysOnTop = byId<HTMLInputElement>("input-always-on-top");
const dayChips = Array.from(document.querySelectorAll<HTMLButtonElement>(".day-chip"));

const openSettingsBtn = byId<HTMLButtonElement>("open-settings");
const closeSettingsBtn = byId<HTMLButtonElement>("close-settings");
const quitBtn = byId<HTMLButtonElement>("quit-app");

const pickerSheet = byId("picker-sheet");
const pickerTitle = byId("picker-title");
const pickerCurrent = byId("picker-current");
const pickerHours = byId("picker-hours");
const pickerMinutes = byId("picker-minutes");
const pickerDone = byId<HTMLButtonElement>("picker-done");

// ---------- State ----------

let store: Store;
let schedule: Schedule = DEFAULT_SCHEDULE;
let alwaysOnTop = true;
let records: Records = {};
let currentDateKey = "";
let postWorkChoice: PostWorkChoice | null = null;
let settingsOpen = false;
let clockPositionBeforeSettings: PhysicalPosition | null = null;
let settingsTransition: Promise<void> = Promise.resolve();

function save(key: string, value: unknown): void {
  void store.set(key, value).catch((error) => console.error(`Failed to save "${key}"`, error));
}

// ---------- Clock rendering ----------

function refreshDailyChoice(now: Date): void {
  const dateKey = localDateKey(now);
  if (dateKey === currentDateKey) return;
  currentDateKey = dateKey;
  postWorkChoice = choiceForDate(records, dateKey);
}

function renderClock(): void {
  const now = new Date();
  refreshDailyChoice(now);

  const state = evaluate(now, schedule, postWorkChoice);
  const afterWork = state.phase === "overtime" || state.phase === "off-work";
  const isOvertime = state.phase === "overtime";

  if (clockCard.dataset.phase !== state.phase) clockCard.dataset.phase = state.phase;
  setText(clockTime, `${pad2(now.getHours())}:${pad2(now.getMinutes())}`);
  setText(clockSeconds, pad2(now.getSeconds()));
  setText(statusText, PHASE_LABELS[state.phase]);
  setText(countdownLabel, state.targetLabel);
  setText(countdownValue, isOvertime ? `+${state.countdownText}` : state.countdownText);
  setHidden(postWorkActions, !afterWork);
  setHidden(countdownValue, state.phase === "off-work");
  setPressed(chooseOvertimeBtn, isOvertime);
  setPressed(chooseOffBtn, state.phase === "off-work" && postWorkChoice === "off");
  setWidth(progressFill, `${(state.progress * 100).toFixed(1)}%`);
}

function syncWorkBar(): void {
  setText(workStartLabel, schedule.workStart);
  setText(workEndLabel, schedule.workEnd);
}

function choosePostWork(choice: PostWorkChoice): void {
  if (postWorkChoice === choice) return;
  postWorkChoice = choice;
  records = withChoice(records, currentDateKey, choice, Date.now());
  save("records", records);
  renderClock();
}

/** Re-render just after every wall-clock second: fewer wakeups than polling, and the seconds digit never lags. */
function tickEverySecond(): void {
  renderClock();
  window.setTimeout(tickEverySecond, 1000 - (Date.now() % 1000));
}

// ---------- Time fields & picker ----------

const PICKER_MINUTE_STEP = 5;
const PICKER_HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const PICKER_MINUTES = Array.from({ length: 60 / PICKER_MINUTE_STEP }, (_, index) => index * PICKER_MINUTE_STEP);

let pickerField: TimeFieldKey | null = null;
let pickerValue = "00:00";

function timeFieldValue(key: TimeFieldKey): string {
  return timeFields[key].dataset.value ?? "00:00";
}

function setTimeFieldValue(key: TimeFieldKey, value: string): void {
  const field = timeFields[key];
  field.dataset.value = value;
  const display = field.querySelector<HTMLButtonElement>("[data-role='display']");
  if (display) display.textContent = value;
}

function syncLunchInputsDisabled(): void {
  const disabled = !schedule.lunchEnabled;
  for (const key of ["lunchStart", "lunchEnd"] as const) {
    const field = timeFields[key];
    field.classList.toggle("disabled", disabled);
    field.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
      button.disabled = disabled;
    });
  }
}

function bindTimeFields(): void {
  for (const key of TIME_FIELD_KEYS) {
    timeFields[key].addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      const stepButton = target.closest<HTMLButtonElement>("[data-step]");
      if (stepButton) {
        setTimeFieldValue(key, shiftTime(timeFieldValue(key), Number(stepButton.dataset.step)));
        applyForm();
      } else if (target.closest("[data-role='display']")) {
        openPicker(key);
      }
    });
  }
}

function buildPickerOptions(): void {
  for (const hour of PICKER_HOURS) pickerHours.append(pickerOption(hour, "hours"));
  for (const minute of PICKER_MINUTES) pickerMinutes.append(pickerOption(minute, "minutes"));
}

function pickerOption(value: number, part: "hours" | "minutes"): HTMLButtonElement {
  const option = document.createElement("button");
  option.type = "button";
  option.className = "picker-option";
  option.dataset.value = String(value);
  option.textContent = String(value).padStart(2, "0");
  option.addEventListener("click", () => {
    pickerValue = replaceTimePart(pickerValue, part, value);
    renderPicker();
    if (part === "minutes") confirmPicker(); // picking the minute completes the selection
  });
  return option;
}

function openPicker(key: TimeFieldKey): void {
  pickerField = key;
  pickerValue = timeFieldValue(key);
  pickerTitle.textContent = TIME_FIELD_TITLES[key];
  renderPicker();
  setHidden(pickerSheet, false);
  scrollPickerToSelection();
}

function renderPicker(): void {
  pickerCurrent.textContent = pickerValue;
  const [hours, minutes] = pickerValue.split(":").map(Number);
  markPickerSelection(pickerHours, hours);
  markPickerSelection(pickerMinutes, minutes);
}

function markPickerSelection(column: HTMLElement, selectedValue: number): void {
  column.querySelectorAll<HTMLButtonElement>(".picker-option").forEach((option) => {
    const selected = Number(option.dataset.value) === selectedValue;
    option.classList.toggle("selected", selected);
    option.setAttribute("aria-pressed", String(selected));
  });
}

function scrollPickerToSelection(): void {
  for (const column of [pickerHours, pickerMinutes]) {
    const selected = column.querySelector<HTMLElement>(".picker-option.selected");
    if (selected) column.scrollTop = selected.offsetTop - column.clientHeight / 2 + selected.offsetHeight / 2;
  }
}

function confirmPicker(): void {
  if (!pickerField) return;
  setTimeFieldValue(pickerField, pickerValue);
  closePicker();
  applyForm();
}

function closePicker(): void {
  if (!pickerSheet.classList.contains("hidden")) setHidden(pickerSheet, true);
  pickerField = null;
}

// ---------- Settings form ----------

function syncForm(): void {
  for (const key of TIME_FIELD_KEYS) setTimeFieldValue(key, schedule[key]);
  inputLunchEnabled.checked = schedule.lunchEnabled;
  syncLunchInputsDisabled();
  inputAlwaysOnTop.checked = alwaysOnTop;
  for (const chip of dayChips) {
    chip.classList.toggle("active", schedule.workdays.includes(Number(chip.dataset.day)));
  }
  formError.textContent = "";
}

function readForm(): Schedule {
  return {
    workStart: timeFieldValue("workStart"),
    workEnd: timeFieldValue("workEnd"),
    lunchEnabled: inputLunchEnabled.checked,
    lunchStart: timeFieldValue("lunchStart"),
    lunchEnd: timeFieldValue("lunchEnd"),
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
  syncWorkBar();
  save("schedule", schedule);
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

async function applyAlwaysOnTop(): Promise<void> {
  const next = inputAlwaysOnTop.checked;
  try {
    await appWindow.setAlwaysOnTop(next);
  } catch (error) {
    inputAlwaysOnTop.checked = alwaysOnTop;
    console.error("Failed to toggle always-on-top", error);
    return;
  }
  alwaysOnTop = next;
  save("alwaysOnTop", alwaysOnTop);
}

// ---------- Window ----------

function setSettingsOpen(open: boolean): void {
  // Serialize transitions so quick clicks cannot interleave resize/move calls.
  settingsTransition = settingsTransition
    .then(() => transitionSettings(open))
    .catch((error) => console.error("Failed to switch view", error));
}

async function transitionSettings(open: boolean): Promise<void> {
  if (settingsOpen === open) return;
  settingsOpen = open;
  closePicker();
  if (open) {
    syncForm();
    clockPositionBeforeSettings = await appWindow.outerPosition();
  }
  setHidden(clockCard, open);
  setHidden(settingsView, !open);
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

async function trackPosition(): Promise<void> {
  let saveTimer: number | undefined;
  await appWindow.onMoved(({ payload }) => {
    if (settingsOpen) return; // temporary shifts while the settings panel is open are not the clock position
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => save("position", { x: payload.x, y: payload.y }), POSITION_SAVE_DELAY);
  });
}

// ---------- Bootstrap ----------

async function loadInitialState(): Promise<void> {
  store = await load("store.json", { autoSave: 200 });
  schedule = normalizeSchedule(await store.get<unknown>("schedule"));
  alwaysOnTop = (await store.get<boolean>("alwaysOnTop")) ?? true;
  records = normalizeRecords(await store.get<unknown>("records"));
}

function bindEvents(): void {
  openSettingsBtn.addEventListener("click", () => setSettingsOpen(true));
  closeSettingsBtn.addEventListener("click", () => setSettingsOpen(false));
  quitBtn.addEventListener("click", () => void appWindow.close());
  chooseOvertimeBtn.addEventListener("click", () => choosePostWork("overtime"));
  chooseOffBtn.addEventListener("click", () => choosePostWork("off"));

  inputLunchEnabled.addEventListener("change", applyForm);
  inputAlwaysOnTop.addEventListener("change", () => void applyAlwaysOnTop());
  for (const chip of dayChips) {
    chip.addEventListener("click", onDayChipClick);
  }

  buildPickerOptions();
  bindTimeFields();
  pickerDone.addEventListener("click", confirmPicker);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !pickerSheet.classList.contains("hidden")) closePicker();
  });
}

async function main(): Promise<void> {
  await loadInitialState();
  await appWindow.setAlwaysOnTop(alwaysOnTop);
  await restorePosition();
  await appWindow.show();
  await trackPosition();
  bindEvents();
  syncWorkBar();
  tickEverySecond();
}

void main().catch((error) => console.error("Offclock failed to start", error));
