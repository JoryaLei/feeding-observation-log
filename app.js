import {
  FEEDING_METHODS,
  FEEDING_EASE_LEVELS,
  FOOD_FORMS,
  NUTRITION_TAGS,
  PREFERENCE_LEVELS,
  createMealDraft,
  defaultMealTitle,
  feedingEaseForEntry,
  groupMealsForCalendar,
  normalizeFoodName,
  normalizeNutritionTags,
  selectFoodForEntry,
  validateMealDraft
} from "./js/domain.js";
import {
  ACCOUNT_SYNC_MODE,
  clearAccountLocalData,
  exportAccountData,
  getMealBundle,
  listFoodSummaries,
  listMealsByDateRange,
  listPendingOperations,
  openObservationDb,
  saveMealBundle,
  setFoodFlags,
  softDeleteMealBundle
} from "./js/local-db.js";
import { createSyncService } from "./js/supabase-sync.js";

if (!globalThis.FEEDING_RUNTIME_CONFIG?.SUPABASE_URL || !globalThis.FEEDING_RUNTIME_CONFIG?.SUPABASE_ANON_KEY) {
  globalThis.FEEDING_RUNTIME_CONFIG = {
    SUPABASE_URL: "https://zjkzahsmwzeucdlrnzjm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_HPdl21KrbbA3V6jZl7JB7g_crgvzrJv"
  };
}

const PAGE_NAMES = {
  today: "今天",
  history: "历史",
  foods: "食材库",
  settings: "设置"
};
const DRAWER_TRANSITION_MS = 180;
const pagePanels = [...document.querySelectorAll("[data-page-panel]")];
const pageTriggers = [...document.querySelectorAll("[data-page-target]")];
const mealDrawer = document.querySelector("#mealDrawer");
const mealForm = document.querySelector("#mealForm");
const dialogOpeners = new WeakMap();
const dialogCloseTimers = new WeakMap();
let toastTimer = 0;
let db;
let syncService;
let activeAccountId = "local";
let authenticatedAccountId = null;
let accountUiRevision = 0;
let mealDraft = null;
let recentFoods = [];
let recentByFood = new Map();
let draftErrors = {};
let historyView = "month";
let historyCursor = new Date();
let historyBundles = [];
let selectedHistoryDate = null;
let pendingDeleteMeal = null;
let foodSummaries = [];
let selectedFoodId = null;
let selectedFoodContext = null;
let selectedConflict = null;
let pendingDataAction = null;
const activeFoodFilters = new Set();

function createId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function localDate(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localTime(now = new Date()) {
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function parseLocalDate(value) {
  const [year, month, day] = String(value).split("-").map(Number);
  return new Date(year, month - 1, day);
}

function monthKey(date) {
  return localDate(new Date(date.getFullYear(), date.getMonth(), 1)).slice(0, 7);
}

function monthBounds(date) {
  return {
    start: localDate(new Date(date.getFullYear(), date.getMonth(), 1)),
    end: localDate(new Date(date.getFullYear(), date.getMonth() + 1, 0))
  };
}

function weekBounds(date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { start: localDate(start), end: localDate(end) };
}

function displayDate(value, { weekday = false } = {}) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    ...(weekday ? { weekday: "short" } : {})
  }).format(parseLocalDate(value));
}

function shortDate(value) {
  const date = parseLocalDate(value);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function setActivePage(pageId, { moveFocus = false } = {}) {
  const nextPage = PAGE_NAMES[pageId] ? pageId : "today";
  pagePanels.forEach((panel) => {
    const isActive = panel.dataset.pagePanel === nextPage;
    panel.hidden = !isActive;
    panel.dataset.active = String(isActive);
  });
  pageTriggers.forEach((trigger) => {
    const isActive = trigger.dataset.pageTarget === nextPage;
    trigger.classList.toggle("is-active", isActive);
    if (trigger.matches("button")) {
      if (isActive) trigger.setAttribute("aria-current", "page");
      else trigger.removeAttribute("aria-current");
    }
  });
  document.title = `${PAGE_NAMES[nextPage]} · 辅食观察记录`;
  window.history.replaceState(null, "", `#page-${nextPage}`);
  if (moveFocus) {
    const heading = document.querySelector(`#page-${nextPage} h1`);
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  }
  if (nextPage === "today" && db) renderTodayPage().catch(() => {});
  if (nextPage === "history" && db) renderHistoryPage().catch(() => {});
  if (nextPage === "foods" && db) renderFoodLibrary().catch(() => {});
  if (nextPage === "settings" && db) renderSettings().catch(() => {});
}

function setCurrentDate() {
  const dateLabel = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "long", day: "numeric", weekday: "long"
  }).format(new Date());
  const dateLine = document.querySelector("#today-date");
  if (dateLine) dateLine.textContent = dateLabel.replace("星期", " · 星期");
}

function openDialog(dialog, opener) {
  if (!(dialog instanceof HTMLDialogElement)) return;
  const pendingClose = dialogCloseTimers.get(dialog);
  if (pendingClose) window.clearTimeout(pendingClose);
  dialogCloseTimers.delete(dialog);
  dialog.classList.remove("is-closing");
  dialogOpeners.set(dialog, opener || document.activeElement);
  if (!dialog.open) dialog.showModal();
}

function closeDialog(dialog) {
  if (!(dialog instanceof HTMLDialogElement) || !dialog.open) return;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!dialog.classList.contains("bottom-drawer") || reduceMotion) {
    dialog.close();
    return;
  }
  if (dialog.classList.contains("is-closing")) return;
  dialog.classList.add("is-closing");
  const timer = window.setTimeout(() => dialog.close(), DRAWER_TRANSITION_MS);
  dialogCloseTimers.set(dialog, timer);
}

function returnDialogFocus(dialog) {
  const opener = dialogOpeners.get(dialog);
  dialogOpeners.delete(dialog);
  if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
}

function currentAccountContext() {
  return {
    accountId: activeAccountId,
    authenticatedAccountId,
    revision: accountUiRevision
  };
}

function isCurrentAccountContext(context) {
  return Boolean(context)
    && context.accountId === activeAccountId
    && context.authenticatedAccountId === authenticatedAccountId
    && context.revision === accountUiRevision;
}

function closeDialogImmediately(dialog) {
  if (!(dialog instanceof HTMLDialogElement)) return;
  const pendingClose = dialogCloseTimers.get(dialog);
  if (pendingClose) window.clearTimeout(pendingClose);
  dialogCloseTimers.delete(dialog);
  dialogOpeners.delete(dialog);
  dialog.classList.remove("is-closing");
  if (dialog.open) dialog.close();
}

function clearAccountScopedUi() {
  document.querySelector('[data-testid="today-meal-list"]')?.replaceChildren();
  document.querySelector("#todayFoodSummary")?.replaceChildren();
  document.querySelector('[data-testid="history-calendar"]')?.replaceChildren();
  document.querySelector('[data-testid="history-week-timeline"]')?.replaceChildren();
  document.querySelector("#historyDayDetail [data-day-detail-content]")?.replaceChildren();
  document.querySelector("#dayDetailDialog [data-day-detail-content]")?.replaceChildren();
  document.querySelector("#foodLibraryGrid")?.replaceChildren();
}

function invalidateAccountUiState() {
  accountUiRevision += 1;
  for (const dialog of document.querySelectorAll("dialog")) closeDialogImmediately(dialog);
  mealDraft = null;
  recentFoods = [];
  recentByFood = new Map();
  draftErrors = {};
  historyBundles = [];
  selectedHistoryDate = null;
  pendingDeleteMeal = null;
  foodSummaries = [];
  selectedFoodId = null;
  selectedFoodContext = null;
  selectedConflict = null;
  pendingDataAction = null;
  clearAccountScopedUi();
}

async function openDayDetail(date, opener) {
  if (!date || !db) return;
  const accountContext = currentAccountContext();
  selectedHistoryDate = date;
  await renderDayDetail(date, accountContext);
  if (!isCurrentAccountContext(accountContext)) return;
  document.querySelectorAll("[data-history-date]").forEach((cell) => {
    cell.classList.toggle("calendar-cell--selected", cell.dataset.historyDate === date);
  });
  if (window.matchMedia("(max-width: 720px)").matches) {
    openDialog(document.querySelector("#dayDetailDialog"), opener);
    return;
  }
  const detail = document.querySelector("#historyDayDetail");
  if (detail) {
    detail.setAttribute("tabindex", "-1");
    detail.focus({ preventScroll: true });
    detail.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function showToast(message) {
  const toast = document.querySelector("#statusToast");
  const output = document.querySelector("#toastMessage");
  if (!toast || !output) return;
  window.clearTimeout(toastTimer);
  output.textContent = message;
  toast.hidden = false;
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 2600);
}

function optionMarkup(options, selected) {
  return ["<option value=\"\">请选择</option>", ...options.map((option) => (
    `<option value="${escapeHtml(option)}"${option === selected ? " selected" : ""}>${escapeHtml(option)}</option>`
  ))].join("");
}

function errorMarkup(key) {
  const message = draftErrors[key] ?? "";
  return `<span class="field-error" data-error-for="${key}"${message ? "" : " hidden"}>${escapeHtml(message)}</span>`;
}

function preferenceMarkup(entry, index) {
  return PREFERENCE_LEVELS.map((level) => {
    const selected = entry.preference === level;
    return `<button type="button" data-entry-index="${index}" data-set-preference="${escapeHtml(level)}" aria-pressed="${selected}" class="${selected ? "is-selected" : ""}">${escapeHtml(level)}</button>`;
  }).join("");
}

function feedingEaseMarkup(entry, index) {
  const feedingEase = feedingEaseForEntry(entry);
  return FEEDING_EASE_LEVELS.map((level) => {
    const selected = feedingEase === level;
    return `<button type="button" data-entry-index="${index}" data-set-feeding-ease="${escapeHtml(level)}" aria-pressed="${selected}" class="${selected ? "is-selected" : ""}">${escapeHtml(level)}</button>`;
  }).join("");
}

function nutritionTagMarkup(entry, index) {
  if (!entry.isNewSuggestion) return "";
  const selected = new Set(normalizeNutritionTags(entry.nutritionTags));
  return `<fieldset class="choice-fieldset nutrition-tag-choice">
    <legend>食材分类</legend>
    <div class="nutrition-tag-control">${NUTRITION_TAGS.map((tag) => `
      <label><input type="checkbox" data-entry-index="${index}" data-entry-tag value="${escapeHtml(tag)}"${selected.has(tag) ? " checked" : ""} />${escapeHtml(tag)}</label>`).join("")}
    </div>
  </fieldset>`;
}

function foodSuggestionMarkup(index, query = "") {
  const normalized = normalizeFoodName(query);
  const exact = recentByFood.has(normalized);
  const matching = recentFoods.filter((food) => !normalized || normalizeFoodName(food.name).includes(normalized));
  const recent = matching.filter((food) => food.lastEntry).slice(0, 5);
  const remaining = matching.filter((food) => !recent.includes(food));
  const buttons = [
    ...recent.map((food) => `<button type="button" data-entry-index="${index}" data-select-food="${escapeHtml(food.name)}"><span>${escapeHtml(food.name)}</span><small>最近用过</small></button>`),
    ...remaining.map((food) => `<button type="button" data-entry-index="${index}" data-select-food="${escapeHtml(food.name)}"><span>${escapeHtml(food.name)}</span><small>食材库</small></button>`)
  ];
  if (normalized && !exact) {
    buttons.push(`<button type="button" class="create-food-option" data-entry-index="${index}" data-select-food="${escapeHtml(query.trim())}"><span>新建食材“${escapeHtml(query.trim())}”</span><small>保留这个名称</small></button>`);
  }
  if (buttons.length === 0) buttons.push("<p>输入名称以新建食材</p>");
  return buttons.join("");
}

function shouldShowAdvanced(entry) {
  return entry.advancedOpen || entry.isNewSuggestion || entry.observeIndividually || feedingEaseForEntry(entry) !== "顺利" || Boolean(entry.notes);
}

function entryStatusMarkup(entry) {
  return [
    entry.isNewSuggestion
      ? '<span class="status-pill status-pill--actual"><span class="status-dot" aria-hidden="true"></span>新食材</span>'
      : '<span class="status-pill"><span class="status-dot" aria-hidden="true"></span>已有记录</span>',
    entry.observeIndividually
      ? '<span class="status-pill status-pill--corrected"><span class="status-dot" aria-hidden="true"></span>单独观察</span>'
      : ""
  ].join("");
}

function renderMealEntries(draft = mealDraft) {
  const container = document.querySelector("#mealEntries");
  if (!container || !draft) return;
  container.innerHTML = draft.entries.map((entry, index) => {
    const advanced = shouldShowAdvanced(entry);
    const foodNameKey = `entries.${index}.foodName`;
    const amountKey = `entries.${index}.amount`;
    const preferenceKey = `entries.${index}.preference`;
    return `
      <fieldset class="food-entry-shell" data-food-entry data-entry-id="${escapeHtml(entry.id)}">
        <legend>食材 ${index + 1}</legend>
        ${draft.entries.length > 1 ? `<button class="remove-food-button" type="button" data-remove-entry="${index}" aria-label="移除食材 ${index + 1}" title="移除食材">×</button>` : ""}
        <label>食材名称
          <input type="text" value="${escapeHtml(entry.foodName)}" data-entry-index="${index}" data-entry-field="foodName" data-field-key="${foodNameKey}" autocomplete="off" aria-label="食材名称" placeholder="例如：南瓜" aria-invalid="${Boolean(draftErrors[foodNameKey])}" />
          ${errorMarkup(foodNameKey)}
        </label>
        <div class="food-suggestions" data-food-suggestions="${index}" hidden>${foodSuggestionMarkup(index, entry.foodName)}</div>
        <div class="entry-status-line" aria-label="食材状态">${entryStatusMarkup(entry)}</div>
        <label>进食量
          <input type="text" value="${escapeHtml(entry.amount)}" data-entry-index="${index}" data-entry-field="amount" data-field-key="${amountKey}" aria-label="进食量" placeholder="例如：2 小勺、半根" aria-invalid="${Boolean(draftErrors[amountKey])}" />
          ${errorMarkup(amountKey)}
        </label>
        <div class="form-grid entry-form-grid">
          <label>食材形态<select data-entry-index="${index}" data-entry-field="form" aria-label="食材形态">${optionMarkup(FOOD_FORMS, entry.form)}</select></label>
          <label>进食方式<select data-entry-index="${index}" data-entry-field="method" aria-label="进食方式">${optionMarkup(FEEDING_METHODS, entry.method)}</select></label>
        </div>
        <fieldset class="choice-fieldset">
          <legend>喜欢程度</legend>
          <div class="preference-control" role="group" aria-label="喜欢程度">${preferenceMarkup(entry, index)}</div>
          ${errorMarkup(preferenceKey)}
        </fieldset>
        <fieldset class="choice-fieldset">
          <legend>进食顺利</legend>
          <div class="segmented-control smooth-control" role="group" aria-label="进食顺利">
            ${feedingEaseMarkup(entry, index)}
          </div>
        </fieldset>
        ${advanced ? "" : `<button class="secondary-button entry-observation-button" type="button" data-show-observation="${index}">记录观察</button>`}
        <div class="entry-advanced"${advanced ? "" : " hidden"}>
          <div class="observation-toggles">
            <label><input type="checkbox" data-entry-index="${index}" data-entry-field="isNewSuggestion"${entry.isNewSuggestion ? " checked" : ""} />新食材</label>
            <label><input type="checkbox" data-entry-index="${index}" data-entry-field="observeIndividually"${entry.observeIndividually ? " checked" : ""} />单独观察</label>
          </div>
          ${nutritionTagMarkup(entry, index)}
          <label>观察备注<textarea rows="2" data-entry-index="${index}" data-entry-field="notes" aria-label="观察备注" placeholder="可选，记录不太顺利或需要留意的情况">${escapeHtml(entry.notes)}</textarea></label>
        </div>
      </fieldset>`;
  }).join("");
}

function updateResolvedFoodEntry(index) {
  const entry = mealDraft?.entries[index];
  const shell = mealForm?.querySelectorAll("[data-food-entry]")[index];
  if (!entry || !shell) return;

  const values = { foodName: entry.foodName, form: entry.form, method: entry.method };
  for (const [fieldName, value] of Object.entries(values)) {
    const field = shell.querySelector(`[data-entry-field="${fieldName}"]`);
    if (field) field.value = value;
  }
  for (const fieldName of ["isNewSuggestion", "observeIndividually"]) {
    const field = shell.querySelector(`[data-entry-field="${fieldName}"]`);
    if (field) field.checked = Boolean(entry[fieldName]);
  }

  shell.querySelector(".entry-status-line").innerHTML = entryStatusMarkup(entry);
  const tagControls = shell.querySelectorAll("[data-entry-tag]");
  if (Boolean(tagControls.length) !== Boolean(entry.isNewSuggestion)) {
    renderMealEntries();
    return;
  }
  const selectedTags = new Set(normalizeNutritionTags(entry.nutritionTags));
  tagControls.forEach((field) => { field.checked = selectedTags.has(field.value); });
  const advanced = shouldShowAdvanced(entry);
  const advancedFields = shell.querySelector(".entry-advanced");
  advancedFields.hidden = !advanced;
  const observationButton = shell.querySelector("[data-show-observation]");
  if (advanced) {
    observationButton?.remove();
  } else if (!observationButton) {
    advancedFields.insertAdjacentHTML("beforebegin", `<button class="secondary-button entry-observation-button" type="button" data-show-observation="${index}">记录观察</button>`);
  }
  shell.querySelector(`[data-food-suggestions="${index}"]`).hidden = true;
}

function updateAutomaticTitle() {
  if (!mealDraft || mealDraft.titleTouched) return;
  mealDraft.title = defaultMealTitle(mealDraft.entries);
  const titleInput = mealForm?.elements.mealTitle;
  if (titleInput) titleInput.value = mealDraft.title;
}

function entryFromNewDraft(entry, index) {
  return {
    ...entry,
    id: entry.id ?? createId(),
    foodName: entry.foodName ?? "",
    amount: entry.amount ?? "",
    form: entry.form ?? "",
    method: entry.method ?? "",
    preference: entry.preference ?? "",
    isSmooth: entry.isSmooth ?? true,
    feedingEase: feedingEaseForEntry(entry),
    nutritionTags: normalizeNutritionTags(entry.nutritionTags),
    isNewSuggestion: entry.isNewSuggestion ?? true,
    observeIndividually: entry.observeIndividually ?? true,
    notes: entry.notes ?? "",
    sortOrder: index
  };
}

async function openMealDrawer({ mealId = null, initialDate = null, opener = null } = {}) {
  if (!db) return;
  const accountContext = currentAccountContext();
  const loadedFoods = (await listFoodSummaries(db)).filter((food) => food.accountId === accountContext.accountId);
  if (!isCurrentAccountContext(accountContext)) return;
  recentFoods = loadedFoods;
  recentFoods.sort((left, right) => {
    const leftRecent = `${left.lastEntry?.date ?? ""}T${left.lastEntry?.mealTime ?? ""}`;
    const rightRecent = `${right.lastEntry?.date ?? ""}T${right.lastEntry?.mealTime ?? ""}`;
    return rightRecent.localeCompare(leftRecent) || String(left.name).localeCompare(String(right.name), "zh-CN");
  });
  recentByFood = new Map(recentFoods.map((food) => [normalizeFoodName(food.name), food]));
  draftErrors = {};

  if (mealId) {
    const bundle = await getMealBundle(db, mealId);
    if (!isCurrentAccountContext(accountContext) || !bundle || bundle.meal.accountId !== accountContext.accountId) return;
    const titleTouched = bundle.meal.titleTouched ?? bundle.meal.title !== defaultMealTitle(bundle.entries);
    mealDraft = {
      ...bundle.meal,
      entries: bundle.entries.map(entryFromNewDraft),
      milkFeed: bundle.milkFeed ? { ...bundle.milkFeed } : null,
      titleTouched,
      accountUiRevision: accountContext.revision,
      editing: true
    };
  } else {
    const now = new Date();
    const created = createMealDraft(now, recentByFood);
    mealDraft = {
      ...created,
      accountId: accountContext.accountId,
      accountUiRevision: accountContext.revision,
      date: initialDate ?? created.date,
      entries: created.entries.map(entryFromNewDraft),
      titleTouched: false,
      editing: false
    };
  }

  document.querySelector("#meal-drawer-mode").textContent = mealDraft.editing ? "编辑记录" : "新增记录";
  document.querySelector("#meal-drawer-title").textContent = mealDraft.editing ? "编辑这一餐" : "记录这一餐";
  mealForm.elements.mealDate.value = mealDraft.date;
  mealForm.elements.mealTime.value = mealDraft.mealTime;
  mealForm.elements.mealTitle.value = mealDraft.title;
  mealForm.elements.mealNotes.value = mealDraft.notes ?? "";
  const milkSection = document.querySelector("#milkSection");
  milkSection.open = Boolean(mealDraft.milkFeed);
  mealForm.elements.milkTime.value = mealDraft.milkFeed?.feedTime ?? "";
  mealForm.elements.milkOffered.value = mealDraft.milkFeed?.offeredMl ?? "";
  mealForm.elements.milkConsumed.value = mealDraft.milkFeed?.consumedMl ?? "";
  renderMealEntries();
  renderStaticErrors();
  openDialog(mealDrawer, opener);
  window.requestAnimationFrame(() => mealForm.elements.mealDate.focus({ preventScroll: true }));
}

function resolveFoodSelection(index, displayName, { render = true } = {}) {
  const entry = mealDraft?.entries[index];
  if (!entry) return;
  const normalized = normalizeFoodName(displayName);
  const selected = selectFoodForEntry(entry, displayName, recentByFood);
  if (selected.isNewSuggestion) {
    selected.form = entry.form;
    selected.method = entry.method;
    selected.isNewSuggestion = entry.isNewSuggestion ?? true;
    selected.observeIndividually = entry.observeIndividually ?? true;
  } else {
    selected.foodId = recentByFood.get(normalized)?.id;
    selected.nutritionTags = [];
  }
  mealDraft.entries[index] = entryFromNewDraft(selected, index);
  updateAutomaticTitle();
  if (render) updateResolvedFoodEntry(index);
}

function resolveTypedExistingFoods() {
  mealDraft.entries.forEach((entry, index) => {
    const existingFood = recentByFood.get(normalizeFoodName(entry.foodName));
    if (existingFood && !entry.foodId) {
      resolveFoodSelection(index, entry.foodName, { render: false });
    }
  });
}

function addFoodEntry() {
  syncStaticDraftFields();
  const previous = mealDraft.entries.at(-1) ?? {};
  mealDraft.entries.push(entryFromNewDraft({
    foodName: "",
    amount: "",
    form: previous.form ?? "",
    method: previous.method ?? "",
    preference: "",
    isSmooth: true,
    feedingEase: "顺利",
    nutritionTags: [],
    isNewSuggestion: true,
    observeIndividually: true,
    notes: ""
  }, mealDraft.entries.length));
  updateAutomaticTitle();
  renderMealEntries();
  mealDrawer.querySelector("[data-food-entry]:last-child input[data-entry-field='foodName']")?.focus();
}

function renderStaticErrors() {
  document.querySelectorAll("#mealForm [data-error-for]").forEach((output) => {
    const message = draftErrors[output.dataset.errorFor] ?? "";
    output.textContent = message;
    output.hidden = !message;
  });
  for (const [name, key] of [["mealDate", "date"], ["mealTime", "mealTime"], ["milkTime", "milkFeed.feedTime"], ["milkOffered", "milkFeed.offeredMl"], ["milkConsumed", "milkFeed.consumedMl"]]) {
    const field = mealForm.elements[name];
    if (field) field.setAttribute("aria-invalid", String(Boolean(draftErrors[key])));
  }
}

function syncStaticDraftFields() {
  mealDraft.date = mealForm.elements.mealDate.value;
  mealDraft.mealTime = mealForm.elements.mealTime.value;
  mealDraft.title = mealForm.elements.mealTitle.value.trim();
  mealDraft.notes = mealForm.elements.mealNotes.value.trim();
  if (mealDraft.milkFeed) {
    mealDraft.milkFeed.feedTime = mealForm.elements.milkTime.value;
    mealDraft.milkFeed.offeredMl = mealForm.elements.milkOffered.value;
    mealDraft.milkFeed.consumedMl = mealForm.elements.milkConsumed.value;
  }
  mealForm.querySelectorAll("[data-food-entry]").forEach((shell, index) => {
    const entry = mealDraft.entries[index];
    if (!entry) return;
    for (const fieldName of ["foodName", "amount", "form", "method", "notes"]) {
      const field = shell.querySelector(`[data-entry-field="${fieldName}"]`);
      if (field) entry[fieldName] = field.value;
    }
    for (const fieldName of ["isNewSuggestion", "observeIndividually"]) {
      const field = shell.querySelector(`[data-entry-field="${fieldName}"]`);
      if (field) entry[fieldName] = field.checked;
    }
    entry.nutritionTags = [...shell.querySelectorAll("[data-entry-tag]:checked")].map((field) => field.value);
  });
  if (!mealDraft.titleTouched) {
    mealDraft.title = defaultMealTitle(mealDraft.entries);
    mealForm.elements.mealTitle.value = mealDraft.title;
  }
}

function ensureMilkDraft() {
  if (!mealDraft || mealDraft.milkFeed) return;
  const feedTime = mealForm.elements.milkTime.value || localTime();
  mealDraft.milkFeed = {
    id: createId(),
    feedTime,
    offeredMl: mealForm.elements.milkOffered.value,
    consumedMl: mealForm.elements.milkConsumed.value
  };
  mealForm.elements.milkTime.value = feedTime;
}

function removeMilkDraft() {
  if (!mealDraft) return;
  mealDraft.milkFeed = null;
  for (const fieldName of ["milkTime", "milkOffered", "milkConsumed"]) {
    mealForm.elements[fieldName].value = "";
  }
  for (const errorKey of ["milkFeed.feedTime", "milkFeed.offeredMl", "milkFeed.consumedMl"]) {
    delete draftErrors[errorKey];
  }
  renderStaticErrors();
  document.querySelector("#milkSection").open = false;
}

function mealBundleFromDraft() {
  const timestamp = new Date().toISOString();
  const mealId = mealDraft.id ?? createId();
  const accountId = mealDraft.accountId ?? activeAccountId;
  return {
    meal: {
      id: mealId,
      accountId,
      date: mealDraft.date,
      mealTime: mealDraft.mealTime,
      title: mealDraft.title || defaultMealTitle(mealDraft.entries),
      titleTouched: mealDraft.titleTouched,
      notes: mealDraft.notes,
      version: mealDraft.version ?? 0,
      createdAt: mealDraft.createdAt ?? timestamp,
      updatedAt: timestamp
    },
    entries: mealDraft.entries.map((entry, index) => ({
      ...entry,
      id: entry.id ?? createId(),
      mealId,
      accountId,
      foodName: String(entry.foodName).trim(),
      amount: String(entry.amount).trim(),
      feedingEase: feedingEaseForEntry(entry),
      isSmooth: feedingEaseForEntry(entry) === "顺利",
      sortOrder: index
    })),
    milkFeed: mealDraft.milkFeed ? {
      ...mealDraft.milkFeed,
      id: mealDraft.milkFeed.id ?? createId(),
      mealId,
      accountId,
      offeredMl: mealDraft.milkFeed.offeredMl === "" ? null : Number(mealDraft.milkFeed.offeredMl),
      consumedMl: mealDraft.milkFeed.consumedMl === "" ? null : Number(mealDraft.milkFeed.consumedMl)
    } : null
  };
}

async function saveMealFromDrawer(event) {
  event?.preventDefault();
  if (!mealDraft || !db) return;
  if (mealDraft.accountId !== activeAccountId || mealDraft.accountUiRevision !== accountUiRevision) {
    closeDialogImmediately(mealDrawer);
    showToast("账号已变化，请重新打开餐食记录");
    return;
  }
  syncStaticDraftFields();
  resolveTypedExistingFoods();
  draftErrors = {};
  if (!mealDraft.date) draftErrors.date = "请选择日期";
  if (!mealDraft.mealTime) draftErrors.mealTime = "请选择辅食时间";
  const validation = validateMealDraft(mealDraft);
  draftErrors = { ...draftErrors, ...validation.fieldErrors };
  if (Object.keys(draftErrors).length > 0) {
    if (Object.keys(draftErrors).some((key) => key.startsWith("milkFeed."))) {
      document.querySelector("#milkSection").open = true;
    }
    renderMealEntries();
    renderStaticErrors();
    mealForm.querySelector('[aria-invalid="true"]')?.focus();
    return;
  }

  const saveButton = mealForm.querySelector('[data-testid="save-meal"]');
  saveButton.disabled = true;
  try {
    await saveMealBundle(db, mealBundleFromDraft());
    await renderTodayPage();
    await renderHistoryPage();
    await renderSyncStatus();
    closeDialog(mealDrawer);
    showToast("已保存餐食");
    const syncState = syncService?.getState();
    if (syncState?.accountId && navigator.onLine) syncService.syncNow().catch(() => {});
  } catch (error) {
    showToast("保存失败，请重试");
    console.error(error);
  } finally {
    saveButton.disabled = false;
  }
}

function milkValue(value) {
  return value === null || value === undefined || value === "" ? "--" : escapeHtml(value);
}

function mealStickerMarkup(bundle) {
  const { meal, entries, milkFeed } = bundle;
  const foods = entries.map((entry) => entry.foodName).join("、") || meal.title;
  const milk = milkFeed ? `
    <span class="meal-milk">
      <span>奶 ${escapeHtml(milkFeed.feedTime || "--:--")}</span>
      <strong>${milkValue(milkFeed.offeredMl)} / ${milkValue(milkFeed.consumedMl)} ml</strong>
      <small>提供 / 摄入</small>
    </span>` : "";
  return `
    <button class="meal-sticker meal-sticker--actual meal-edit-button${milkFeed ? " has-milk" : ""}" type="button" data-testid="meal-sticker" data-open-meal-drawer data-meal-id="${escapeHtml(meal.id)}" aria-label="编辑${escapeHtml(meal.title || foods)}餐食">
      <span class="meal-time">${escapeHtml(meal.mealTime)}</span>
      <span class="meal-food"><strong>${escapeHtml(meal.title || foods)}</strong><span>${escapeHtml(foods)}</span></span>
      ${milk}
    </button>`;
}

function foodStatusMarkup(food) {
  const statuses = [];
  if (food.isNew) statuses.push("新食材");
  if (food.observeIndividually) statuses.push("单独观察");
  if (food.needsObservation) statuses.push("需观察");
  if (food.isStable) statuses.push("已稳定");
  const preference = food.lastEntry?.preference ? ` · 最近${food.lastEntry.preference}` : "";
  return `<article class="today-food-item"><strong>${escapeHtml(food.name)}</strong><span>${escapeHtml(statuses.join(" · ") || "已有记录")}</span><small>已尝试 ${food.count} 次${escapeHtml(preference)}</small></article>`;
}

async function renderTodayPage() {
  if (!db) return;
  const accountContext = currentAccountContext();
  const today = localDate();
  const meals = (await listMealsByDateRange(db, today, today)).filter((meal) => meal.accountId === accountContext.accountId);
  const bundles = (await Promise.all(meals.map((meal) => getMealBundle(db, meal.id)))).filter(Boolean);
  if (!isCurrentAccountContext(accountContext)) return;
  bundles.sort((left, right) => String(left.meal.mealTime).localeCompare(String(right.meal.mealTime)));
  const empty = document.querySelector("#todayEmpty");
  const timeline = document.querySelector("#todayTimeline");
  const list = document.querySelector('[data-testid="today-meal-list"]');
  empty.hidden = bundles.length > 0;
  timeline.hidden = bundles.length === 0;
  list.innerHTML = bundles.map(mealStickerMarkup).join("");

  const foodIds = new Set(bundles.flatMap((bundle) => bundle.entries.map((entry) => entry.foodId).filter(Boolean)));
  const foods = (await listFoodSummaries(db)).filter((food) => food.accountId === accountContext.accountId && foodIds.has(food.id));
  if (!isCurrentAccountContext(accountContext)) return;
  const summary = document.querySelector("#todayFoodSummary");
  summary.hidden = foods.length === 0;
  summary.innerHTML = foods.map(foodStatusMarkup).join("");
  const statusTitle = document.querySelector("#status-title");
  if (statusTitle) statusTitle.textContent = foods.length ? "今天吃过的食材" : "食材状态";
}

function preferenceEvidence(food) {
  const recent = food.entries.slice(0, 5).map((entry) => entry.preference).filter(Boolean);
  return recent.length ? `最近记录：${recent.join(" → ")}` : "还没有喜欢程度记录";
}

function foodCardMarkup(food) {
  const last = food.lastEntry;
  const smoothCount = food.entries.filter((entry) => feedingEaseForEntry(entry) === "顺利").length;
  const nutritionTags = normalizeNutritionTags(food.nutritionTags);
  const statuses = [
    food.isNew && "新食材",
    food.observeIndividually && "单独观察",
    food.needsObservation && "需观察",
    food.isStable && "已稳定"
  ].filter(Boolean);
  return `<button class="food-evidence-card" type="button" data-testid="food-card" data-food-id="${escapeHtml(food.id)}" aria-label="查看${escapeHtml(food.name)}的记录">
    <span class="food-card-heading"><strong>${escapeHtml(food.name)}</strong><span>${escapeHtml(statuses.join(" · ") || "未设置状态")}</span></span>
    <span class="food-card-metrics"><b>已尝试 ${food.count} 次</b><span>进食顺利 ${smoothCount} 次</span></span>
    <span>最近：${last ? `${escapeHtml(last.date)} · ${escapeHtml(last.form || "未记录形态")} · ${escapeHtml(last.method || "未记录方式")}` : "暂无餐食记录"}</span>
    <small class="food-card-tags">${escapeHtml(nutritionTags.join(" · ") || "未分类")}</small>
    <small>${escapeHtml(preferenceEvidence(food))}</small>
  </button>`;
}

function linkedMealMarkup(entry) {
  const title = entry.mealTitle || entry.foodName || "未命名餐食";
  const dateTime = [entry.date, entry.mealTime].filter(Boolean).join(" · ") || "时间未记录";
  const evidence = [entry.amount, entry.form, entry.method, feedingEaseForEntry(entry)].filter(Boolean).join(" · ") || "本次详情未记录";
  return `<li class="food-linked-meal" data-testid="food-linked-meal">
    <span><strong>${escapeHtml(title)}</strong><time datetime="${escapeHtml(`${entry.date || ""}T${entry.mealTime || ""}`)}">${escapeHtml(dateTime)}</time></span>
    <small>${escapeHtml(evidence)}</small>
  </li>`;
}

export async function renderFoodLibrary() {
  if (!db) return;
  const accountContext = currentAccountContext();
  const summaries = (await listFoodSummaries(db)).filter((food) => food.accountId === accountContext.accountId);
  if (!isCurrentAccountContext(accountContext)) return;
  foodSummaries = summaries;
  const query = normalizeFoodName(document.querySelector('[data-testid="food-search"]')?.value);
  const visible = foodSummaries.filter((food) => (
    (!query || normalizeFoodName(food.name).includes(query))
    && [...activeFoodFilters].every((flag) => Boolean(food[flag]))
  ));
  const grid = document.querySelector("#foodLibraryGrid");
  const empty = document.querySelector("#foodsEmpty");
  const hasAny = foodSummaries.length > 0;
  empty.hidden = hasAny;
  grid.hidden = !hasAny;
  grid.innerHTML = visible.length
    ? groupFoodsByNutritionTag(visible).map(({ label, foods }) => foodGroupMarkup(label, foods)).join("")
    : '<p class="inline-notice">没有同时符合这些筛选条件的食材。</p>';
}

function groupFoodsByNutritionTag(foods) {
  const groups = NUTRITION_TAGS.map((label) => ({
    label,
    foods: foods.filter((food) => normalizeNutritionTags(food.nutritionTags).includes(label))
  })).filter((group) => group.foods.length > 0);
  const untagged = foods.filter((food) => normalizeNutritionTags(food.nutritionTags).length === 0);
  if (untagged.length) groups.push({ label: "未分类", foods: untagged });
  return groups;
}

function foodGroupMarkup(label, foods) {
  return `<section class="food-category" data-testid="food-category-${escapeHtml(label)}" aria-label="${escapeHtml(label)}食材">
    <h2>${escapeHtml(label)}</h2>
    <div class="food-category-grid">${foods.map(foodCardMarkup).join("")}</div>
  </section>`;
}

export function openFoodDetail(foodId, opener) {
  const food = foodSummaries.find((candidate) => candidate.id === foodId);
  if (!food || food.accountId !== activeAccountId) return;
  selectedFoodId = food.id;
  selectedFoodContext = currentAccountContext();
  document.querySelector("#food-detail-title").textContent = food.name;
  document.querySelector("#foodDetailEvidence").innerHTML = `
    <dl class="food-detail-evidence">
      <div><dt>尝试记录</dt><dd>${food.count} 次</dd></div>
      <div><dt>最近形态与方式</dt><dd>${escapeHtml(food.lastEntry?.form || "未记录")} · ${escapeHtml(food.lastEntry?.method || "未记录")}</dd></div>
      <div><dt>喜欢程度</dt><dd>${escapeHtml(preferenceEvidence(food))}</dd></div>
    </dl>
    <section class="food-linked-meals" aria-labelledby="food-linked-meals-title">
      <h3 id="food-linked-meals-title">关联餐食</h3>
      ${food.entries.length ? `<ol>${food.entries.map(linkedMealMarkup).join("")}</ol>` : "<p>暂无关联餐食。</p>"}
    </section>`;
  const form = document.querySelector("#foodFlagsForm");
  ["isNew", "observeIndividually", "needsObservation", "isStable"].forEach((flag) => {
    form.elements[flag].checked = Boolean(food[flag]);
  });
  const selectedTags = new Set(normalizeNutritionTags(food.nutritionTags));
  form.querySelectorAll('[name="nutritionTags"]').forEach((field) => {
    field.checked = selectedTags.has(field.value);
  });
  openDialog(document.querySelector("#foodDetailDrawer"), opener);
}

async function saveFoodFlags(event) {
  event.preventDefault();
  if (!selectedFoodId || !isCurrentAccountContext(selectedFoodContext)) {
    closeDialogImmediately(document.querySelector("#foodDetailDrawer"));
    showToast("账号已变化，请重新打开食材详情");
    return;
  }
  const form = event.currentTarget;
  const flags = {
    ...Object.fromEntries(["isNew", "observeIndividually", "needsObservation", "isStable"].map((flag) => [flag, form.elements[flag].checked])),
    nutritionTags: [...form.querySelectorAll('[name="nutritionTags"]:checked')].map((field) => field.value)
  };
  await setFoodFlags(db, selectedFoodId, flags);
  closeDialog(document.querySelector("#foodDetailDrawer"));
  await Promise.all([renderFoodLibrary(), renderTodayPage(), renderSyncStatus()]);
  showToast("食材信息已保存");
}

function safeSyncNotice(state) {
  if (state?.reason === ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE) return "云端记录已删除。本机副本不会自动上传；重新启用后才会上传。";
  if (state?.reason === ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE_UNCONFIRMED) return "云端删除结果未确认。为避免误上传，本机同步已暂停。";
  if (state?.pendingSessionSwitch) return "另一个账号正在等待切换。请先同步或导出本机记录，再清除本机记录后继续。";
  if (state?.reason === "pending_operations" || state?.reason === "session_account_mismatch") return "先同步或导出本机记录，再切换账号。";
  if (state?.reason === "local_data_conflict") return "本机记录与该账号已有数据无法自动合并，请先导出本机记录。";
  if (state?.status === "failed") return "同步暂时未完成，请稍后重试。";
  return "";
}

export async function renderSettings(state = syncService?.getState()) {
  if (!db || !syncService) return;
  const accountContext = currentAccountContext();
  const configured = syncService.isConfigured();
  const accountId = state?.accountId;
  const pending = await listPendingOperations(db, accountId ?? "local");
  if (!isCurrentAccountContext(accountContext)) return;
  const localArchive = state?.reason === ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE
    || state?.reason === ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE_UNCONFIRMED;
  document.querySelector("#accountIdentity").textContent = state?.pendingSessionSwitch
    ? (state?.email ? `当前本机记录：${state.email}` : "当前本机记录待处理")
    : (state?.email || (accountId && accountId !== "local" ? "已登录" : "未登录"));
  document.querySelector("#syncDescription").textContent = localArchive
    ? "本机副本继续可用，新的记录也只保存在本机。重新启用后会把当前本机副本上传到这个账号。"
    : state?.pendingSessionSwitch
    ? "当前本机记录仍保留在原账号下；完成处理后会继续切换。"
    : configured
    ? "登录后自动同步；离线记录会在网络恢复后继续上传。"
    : "仅保存在这台设备。当前没有配置云端同步。";
  const authButton = document.querySelector('[data-testid="auth-open"]');
  authButton.hidden = !configured || Boolean(accountId && accountId !== "local");
  const syncButton = document.querySelector('[data-testid="sync-now"]');
  const authenticatedMatches = Boolean(accountId) && state?.authenticatedAccountId === accountId;
  const canSync = configured && Boolean(accountId) && accountId !== "local" && !state?.pendingSessionSwitch && authenticatedMatches;
  syncButton.disabled = false;
  syncButton.dataset.canSync = String(canSync);
  syncButton.dataset.syncAction = localArchive ? "resume" : "sync";
  syncButton.setAttribute("aria-disabled", String(!canSync));
  syncButton.textContent = localArchive ? "重新启用云端同步" : pending.length ? `立即同步（${pending.length}）` : "立即同步";
  const signOutButton = document.querySelector('[data-testid="sign-out"]');
  signOutButton.hidden = !accountId || accountId === "local";
  const notice = document.querySelector("#accountNotice");
  notice.textContent = safeSyncNotice(state);
  notice.hidden = !notice.textContent;
  document.querySelector('[data-confirm-data-action="cloud"]').disabled = !configured || !accountId || accountId === "local" || Boolean(state?.pendingSessionSwitch) || !authenticatedMatches;
}

export function openAuthDialog(opener) {
  if (!syncService?.isConfigured()) return;
  const form = document.querySelector("#authForm");
  form.reset();
  document.querySelector("#authError").hidden = true;
  openDialog(document.querySelector("#authDialog"), opener);
  form.elements.email.focus();
}

async function submitAuth(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const email = form.elements.email.value.trim();
  const error = document.querySelector("#authError");
  if (!form.elements.email.checkValidity() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    error.textContent = "请输入有效的邮箱地址";
    error.hidden = false;
    form.elements.email.focus();
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await syncService.signInWithEmail(email);
    closeDialog(document.querySelector("#authDialog"));
    showToast("已发送登录链接，请在邮箱中继续");
  } catch {
    error.textContent = "登录链接暂时无法发送，请稍后重试";
    error.hidden = false;
  } finally {
    submit.disabled = false;
  }
}

function downloadExport(data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `辅食观察记录-${localDate()}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function exportActiveData() {
  const data = await exportAccountData(db, activeAccountId);
  downloadExport(data);
  showToast("已导出当前账号的本机记录");
}

function openDataAction(action, opener) {
  pendingDataAction = { action, ...currentAccountContext() };
  const isCloud = action === "cloud";
  document.querySelector("#data-action-title").textContent = isCloud ? "删除云端数据？" : "清除本机数据？";
  document.querySelector("#dataActionDescription").textContent = isCloud
    ? "只删除当前账号的云端记录。本机副本会保留并暂停上传，直到你明确重新启用云端同步。"
    : "只清除当前账号在这台设备上的记录和待同步队列，不会删除云端数据。建议先导出。";
  document.querySelector("#dataActionPrompt").textContent = `请输入“${isCloud ? "删除云端记录" : "清除本机记录"}”`;
  document.querySelector("#dataActionForm").reset();
  document.querySelector("#dataActionError").hidden = true;
  openDialog(document.querySelector("#dataActionDialog"), opener);
}

async function submitDataAction(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const actionContext = pendingDataAction;
  const phrase = actionContext?.action === "cloud" ? "删除云端记录" : "清除本机记录";
  const error = document.querySelector("#dataActionError");
  if (!actionContext || !isCurrentAccountContext(actionContext)) {
    pendingDataAction = null;
    form.reset();
    error.textContent = "账号已变化，请关闭后重新打开此操作";
    error.hidden = false;
    return;
  }
  if (form.elements.confirmation.value.trim() !== phrase) {
    error.textContent = `请输入“${phrase}”后继续`;
    error.hidden = false;
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const guard = await syncService.validateAccountContext(actionContext, {
      requireActiveSession: actionContext.action === "cloud"
    });
    if (!guard.allowed || !isCurrentAccountContext(actionContext)) {
      pendingDataAction = null;
      form.reset();
      error.textContent = "账号状态已变化，请关闭后重新确认";
      error.hidden = false;
      return;
    }
    if (actionContext.action === "cloud") {
      const result = await syncService.deleteCloudData(actionContext);
      if (result?.status === "pending") throw new Error("Cloud deletion was not accepted");
      if (result?.status === "failed") {
        closeDialog(document.querySelector("#dataActionDialog"));
        showToast("删除结果未确认；本机同步已暂停");
        return;
      }
      showToast("云端记录已删除；本机副本已转为仅本机保存");
    } else {
      await clearAccountLocalData(db, actionContext.accountId);
      const state = await syncService.resumeAuthenticatedSession();
      await Promise.all([
        renderTodayPage(),
        renderHistoryPage(),
        renderFoodLibrary(),
        renderSyncStatus(state),
        renderSettings(state)
      ]);
      showToast("当前账号的本机记录已清除");
    }
    pendingDataAction = null;
    closeDialog(document.querySelector("#dataActionDialog"));
  } catch {
    error.textContent = "操作暂时无法完成，请稍后重试";
    error.hidden = false;
  } finally {
    submit.disabled = false;
  }
}

function conflictTimestamp(value) {
  if (!value) return "未记录修改时间";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未记录修改时间";
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "long", timeStyle: "short" }).format(date);
}

function mealConflictEntryMarkup(entry) {
  const smooth = feedingEaseForEntry(entry);
  const isNewSuggestion = entry.isNewSuggestion ? "新食材" : "已有食材";
  const observeIndividually = entry.observeIndividually ? "单独观察" : "非单独观察";
  return `<li>
    <strong>${escapeHtml(entry.foodName || "未命名食材")}</strong>
    <dl>
      <div><dt>进食量</dt><dd>${escapeHtml(entry.amount || "未记录")}</dd></div>
      <div><dt>形态</dt><dd>${escapeHtml(entry.form || "未记录")}</dd></div>
      <div><dt>方式</dt><dd>${escapeHtml(entry.method || "未记录")}</dd></div>
      <div><dt>喜欢程度</dt><dd>${escapeHtml(entry.preference || "未记录")}</dd></div>
      <div><dt>进食情况</dt><dd>${smooth}</dd></div>
      <div><dt>食材建议</dt><dd>${isNewSuggestion}</dd></div>
      <div><dt>观察方式</dt><dd>${observeIndividually}</dd></div>
      <div><dt>观察备注</dt><dd>${escapeHtml(entry.notes || "无")}</dd></div>
    </dl>
  </li>`;
}

function mealConflictVersionMarkup(label, bundle) {
  const meal = bundle?.meal ?? {};
  const entries = bundle?.entries ?? [];
  const milkFeed = bundle?.milkFeed ?? null;
  const milk = milkFeed
    ? `喂奶 ${escapeHtml(milkFeed.feedTime || "未记录时间")} · 提供 ${milkValue(milkFeed.offeredMl)} ml · 摄入 ${milkValue(milkFeed.consumedMl)} ml`
    : "未记录关联奶量";
  return `<section>
    <h3>${label}</h3>
    <p><strong>${escapeHtml(meal.title || "未命名餐食")}</strong></p>
    <p>${escapeHtml(meal.date || "未记录日期")} · ${escapeHtml(meal.mealTime || "未记录时间")}</p>
    <ol class="conflict-entry-list">${entries.length ? entries.map(mealConflictEntryMarkup).join("") : "<li>未记录食材</li>"}</ol>
    <p class="conflict-milk">${milk}</p>
    <p>餐食备注：${escapeHtml(meal.notes || "无")}</p>
    <p>修改于 ${escapeHtml(conflictTimestamp(meal.updatedAt))}</p>
  </section>`;
}

function foodConflictVersionMarkup(label, food) {
  const flags = [
    food?.isNew && "新食材",
    food?.observeIndividually && "单独观察",
    food?.needsObservation && "需观察",
    food?.isStable && "已稳定"
  ].filter(Boolean).join(" · ") || "未设置状态";
  return `<section>
    <h3>${label}</h3>
    <p><strong>${escapeHtml(food?.name || "未命名食材")}</strong></p>
    <p>${escapeHtml(flags)}</p>
    <p>修改于 ${escapeHtml(conflictTimestamp(food?.updatedAt))}</p>
  </section>`;
}

export function renderConflictDialog(conflict, opener) {
  if (!conflict) return;
  const entityType = conflict.entityType === "food" ? "food" : "meal";
  const accountContext = currentAccountContext();
  if (conflict.accountId && conflict.accountId !== accountContext.accountId) return;
  selectedConflict = {
    id: conflict.id || conflict.sourceMealId || conflict.sourceFoodId,
    entityType,
    ...accountContext
  };
  document.querySelector("#conflict-title").textContent = entityType === "food" ? "选择要保留的食材状态" : "选择要保留的餐食版本";
  document.querySelector("#conflictDescription").textContent = entityType === "food"
    ? "两个设备修改了同一食材状态。请选择一个版本，处理后同步才会继续。"
    : "两个设备修改了同一餐。请逐项比较后选择一个版本，另一个版本不会静默覆盖。";
  const versionMarkup = entityType === "food" ? foodConflictVersionMarkup : mealConflictVersionMarkup;
  document.querySelector("#conflictVersions").innerHTML = `${versionMarkup("本机版本", conflict.local)}${versionMarkup("云端版本", conflict.remote)}`;
  openDialog(document.querySelector("#conflictDialog"), opener);
}

async function resolveConflict(choice) {
  const conflictContext = selectedConflict;
  if (!conflictContext || !isCurrentAccountContext(conflictContext)) {
    closeDialogImmediately(document.querySelector("#conflictDialog"));
    showToast("账号已变化，请重新打开冲突处理");
    return;
  }
  document.querySelectorAll("[data-conflict-choice]").forEach((button) => { button.disabled = true; });
  try {
    await syncService.resolveConflict(conflictContext.id, choice);
    closeDialog(document.querySelector("#conflictDialog"));
    selectedConflict = null;
    showToast("冲突版本已确认");
  } catch {
    showToast("冲突暂时无法处理，请稍后重试");
  } finally {
    document.querySelectorAll("[data-conflict-choice]").forEach((button) => { button.disabled = false; });
  }
}

async function openPendingConflict(opener) {
  const accountContext = currentAccountContext();
  const [conflict] = await syncService.listConflicts();
  if (conflict && isCurrentAccountContext(accountContext)) renderConflictDialog(conflict, opener);
}

function calendarMealStickerMarkup(meal, date) {
  const milkFeed = meal.milkFeed;
  const milkAccessible = milkFeed
    ? `，奶提供${milkValue(milkFeed.offeredMl)}毫升，摄入${milkValue(milkFeed.consumedMl)}毫升`
    : "";
  const milk = milkFeed ? `
    <span class="meal-milk">
      <span>奶 ${escapeHtml(milkFeed.feedTime || "--:--")}</span>
      <strong>${milkValue(milkFeed.offeredMl)} / ${milkValue(milkFeed.consumedMl)} ml</strong>
      <small>提供 / 摄入</small>
    </span>` : "";
  return `
    <button class="meal-sticker meal-sticker--actual meal-sticker--calendar${milkFeed ? " has-milk" : ""}" type="button"
      data-testid="calendar-meal-sticker" data-open-day-detail data-date="${escapeHtml(date)}"
      aria-label="${escapeHtml(`${shortDate(date)} ${meal.mealTime} ${meal.foodSummary}${milkAccessible}`)}">
      <span class="meal-time">${escapeHtml(meal.mealTime)}</span>
      <span class="meal-food"><strong>${escapeHtml(meal.foodSummary)}</strong><span>${escapeHtml(meal.title || "餐食记录")}</span></span>
      ${milk}
    </button>`;
}

function renderMonthGrid(bundles = historyBundles) {
  const container = document.querySelector('[data-testid="history-calendar"]');
  if (!container) return;
  const year = historyCursor.getFullYear();
  const month = historyCursor.getMonth();
  const first = new Date(year, month, 1);
  const firstOffset = (first.getDay() + 6) % 7;
  const dayCount = new Date(year, month + 1, 0).getDate();
  const cellCount = Math.ceil((firstOffset + dayCount) / 7) * 7;
  const grouped = groupMealsForCalendar(bundles, monthKey(historyCursor));
  const today = localDate();
  const cells = [];

  for (let index = 0; index < cellCount; index += 1) {
    const dayNumber = index - firstOffset + 1;
    if (dayNumber < 1 || dayNumber > dayCount) {
      const outside = new Date(year, month, dayNumber);
      cells.push(`<span class="calendar-cell calendar-cell--outside" aria-hidden="true"><span class="calendar-date">${outside.getDate()}</span></span>`);
      continue;
    }
    const date = localDate(new Date(year, month, dayNumber));
    const day = grouped.get(date) ?? { visible: [], remainingCount: 0 };
    const classes = ["calendar-cell"];
    if (date === today) classes.push("calendar-cell--today");
    if (date === selectedHistoryDate) classes.push("calendar-cell--selected");
    cells.push(`
      <div class="${classes.join(" ")}" data-testid="history-date-${date}" data-history-date="${date}">
        <button class="calendar-date-button" type="button" data-open-day-detail data-date="${date}" aria-label="查看${shortDate(date)}详情">
          <span class="calendar-date">${dayNumber}</span>${date === today ? '<span class="today-label">今天</span>' : ""}
        </button>
        <div class="calendar-meals">${day.visible.map((meal) => calendarMealStickerMarkup(meal, date)).join("")}</div>
        ${day.remainingCount ? `<button class="calendar-more" type="button" data-open-day-detail data-date="${date}">还有 ${day.remainingCount} 餐</button>` : ""}
      </div>`);
  }
  container.innerHTML = cells.join("");
}

function renderWeekTimeline(bundles = historyBundles) {
  const container = document.querySelector('[data-testid="history-week-timeline"]');
  if (!container) return;
  const { start } = weekBounds(historyCursor);
  const bundlesByDate = new Map();
  for (const bundle of bundles) {
    const date = bundle.meal.date;
    const meals = bundlesByDate.get(date) ?? [];
    meals.push({
      ...bundle.meal,
      entries: bundle.entries,
      milkFeed: bundle.milkFeed,
      foodSummary: bundle.entries.map((entry) => entry.foodName).filter(Boolean).join("、") || bundle.meal.title || "未命名餐食"
    });
    bundlesByDate.set(date, meals);
  }
  const sections = [];
  const first = parseLocalDate(start);
  for (let offset = 0; offset < 7; offset += 1) {
    const value = new Date(first);
    value.setDate(first.getDate() + offset);
    const date = localDate(value);
    const meals = (bundlesByDate.get(date) ?? []).sort((left, right) => String(left.mealTime).localeCompare(String(right.mealTime)));
    sections.push(`
      <section class="week-day-group${date === selectedHistoryDate ? " is-selected" : ""}" data-history-date="${date}">
        <button class="week-day-heading" type="button" data-open-day-detail data-date="${date}" aria-label="查看${shortDate(date)}详情">
          <strong>${escapeHtml(displayDate(date, { weekday: true }).replace(String(value.getFullYear()) + "年", ""))}</strong>
          <span>${meals.length ? `${meals.length} 餐` : "暂无记录"}</span>
        </button>
        <div class="week-meal-list">${meals.map((meal) => calendarMealStickerMarkup(meal, date)).join("")}</div>
      </section>`);
  }
  container.innerHTML = sections.join("");
}

function detailMealMarkup(bundle) {
  const { meal, entries, milkFeed } = bundle;
  const entriesMarkup = entries.map((entry) => `
    <section class="detail-food-entry">
      <h4>${escapeHtml(entry.foodName)}</h4>
      <dl>
        <div><dt>进食量</dt><dd>${escapeHtml(entry.amount || "未记录")}</dd></div>
        <div><dt>形态</dt><dd>${escapeHtml(entry.form || "未记录")}</dd></div>
        <div><dt>方式</dt><dd>${escapeHtml(entry.method || "未记录")}</dd></div>
        <div><dt>喜欢程度</dt><dd>${escapeHtml(entry.preference || "未记录")}</dd></div>
      </dl>
      <p class="entry-observation"><strong>观察</strong> ${entry.observeIndividually ? "单独观察 · " : ""}${feedingEaseForEntry(entry)}${entry.notes ? ` · ${escapeHtml(entry.notes)}` : ""}</p>
    </section>`).join("");
  const milkMarkup = milkFeed ? `
    <div class="detail-milk">
      <span>奶 ${escapeHtml(milkFeed.feedTime || "--:--")}</span>
      <strong>${milkValue(milkFeed.offeredMl)} / ${milkValue(milkFeed.consumedMl)} ml</strong>
      <small>提供 / 摄入</small>
    </div>` : "";
  const title = meal.title || entries.map((entry) => entry.foodName).join("、") || "未命名餐食";
  return `
    <article class="day-detail-meal" data-testid="day-detail-meal" data-meal-id="${escapeHtml(meal.id)}">
      <header><time>${escapeHtml(meal.mealTime)}</time><h3>${escapeHtml(title)}</h3></header>
      <div class="detail-food-list">${entriesMarkup}</div>
      ${milkMarkup}
      ${meal.notes ? `<p class="meal-notes"><strong>餐食备注</strong> ${escapeHtml(meal.notes)}</p>` : ""}
      <div class="detail-meal-actions">
        <button class="secondary-button" type="button" data-open-meal-drawer data-meal-id="${escapeHtml(meal.id)}" aria-label="编辑${escapeHtml(title)}">编辑餐食</button>
        <button class="text-danger-button" type="button" data-delete-meal data-meal-id="${escapeHtml(meal.id)}" aria-label="删除${escapeHtml(title)}">删除餐食</button>
      </div>
    </article>`;
}

async function bundlesForDate(date, accountContext = currentAccountContext()) {
  const meals = (await listMealsByDateRange(db, date, date)).filter((meal) => meal.accountId === accountContext.accountId);
  const bundles = (await Promise.all(meals.map((meal) => getMealBundle(db, meal.id)))).filter(Boolean);
  if (!isCurrentAccountContext(accountContext)) return [];
  return bundles.sort((left, right) => String(left.meal.mealTime).localeCompare(String(right.meal.mealTime)));
}

async function renderDayDetail(date, accountContext = currentAccountContext()) {
  const bundles = await bundlesForDate(date, accountContext);
  if (!isCurrentAccountContext(accountContext)) return;
  const title = displayDate(date, { weekday: true });
  const markup = bundles.length
    ? `<div class="day-detail-list">${bundles.map(detailMealMarkup).join("")}</div>`
    : '<p class="detail-note">这个日期还没有餐食记录。</p>';
  const desktopTitle = document.querySelector("#history-detail-title");
  const mobileTitle = document.querySelector("#day-detail-title");
  if (desktopTitle) desktopTitle.textContent = title;
  if (mobileTitle) mobileTitle.textContent = title;
  document.querySelectorAll("[data-day-detail-content]").forEach((container) => { container.innerHTML = markup; });
}

function resetDayDetail() {
  const desktopTitle = document.querySelector("#history-detail-title");
  const mobileTitle = document.querySelector("#day-detail-title");
  if (desktopTitle) desktopTitle.textContent = "未选择日期";
  if (mobileTitle) mobileTitle.textContent = "单日详情";
  document.querySelectorAll("[data-day-detail-content]").forEach((container) => {
    container.innerHTML = '<p class="detail-note">选择日期后，这里会按餐次显示完整信息。</p>';
  });
}

async function renderHistoryPage() {
  if (!db) return;
  const accountContext = currentAccountContext();
  const bounds = historyView === "month" ? monthBounds(historyCursor) : weekBounds(historyCursor);
  const meals = (await listMealsByDateRange(db, bounds.start, bounds.end)).filter((meal) => meal.accountId === accountContext.accountId);
  const bundles = (await Promise.all(meals.map((meal) => getMealBundle(db, meal.id)))).filter(Boolean);
  if (!isCurrentAccountContext(accountContext)) return;
  historyBundles = bundles;
  const monthView = document.querySelector("#historyMonthView");
  const weekView = document.querySelector("#historyWeekView");
  monthView.hidden = historyView !== "month";
  weekView.hidden = historyView !== "week";
  const title = document.querySelector("#calendar-title");
  const previous = document.querySelector("[data-history-previous]");
  const next = document.querySelector("[data-history-next]");
  if (historyView === "month") {
    title.textContent = `${historyCursor.getFullYear()}年${historyCursor.getMonth() + 1}月`;
    previous.setAttribute("aria-label", "上个月");
    previous.title = "上个月";
    next.setAttribute("aria-label", "下个月");
    next.title = "下个月";
    renderMonthGrid(historyBundles);
  } else {
    title.textContent = `${shortDate(bounds.start)} - ${shortDate(bounds.end)}`;
    previous.setAttribute("aria-label", "上一周");
    previous.title = "上一周";
    next.setAttribute("aria-label", "下一周");
    next.title = "下一周";
    renderWeekTimeline(historyBundles);
  }
  if (selectedHistoryDate) await renderDayDetail(selectedHistoryDate, accountContext);
  else resetDayDetail();
}

async function openDeleteMealConfirmation(mealId, opener) {
  const accountContext = currentAccountContext();
  const bundle = await getMealBundle(db, mealId);
  if (!isCurrentAccountContext(accountContext) || !bundle || bundle.meal.accountId !== accountContext.accountId) return;
  pendingDeleteMeal = { mealId, ...accountContext };
  const title = bundle.meal.title || bundle.entries.map((entry) => entry.foodName).join("、") || "未命名餐食";
  document.querySelector("#delete-meal-title").textContent = `删除${title}？`;
  document.querySelector("#delete-meal-description").textContent = `${displayDate(bundle.meal.date)} · 餐食和关联的食材、奶量记录会一起删除。`;
  openDialog(document.querySelector("#deleteMealDialog"), opener);
}

async function confirmDeleteMeal() {
  const deleteContext = pendingDeleteMeal;
  if (!deleteContext || !db) return;
  if (!isCurrentAccountContext(deleteContext)) {
    pendingDeleteMeal = null;
    closeDialogImmediately(document.querySelector("#deleteMealDialog"));
    showToast("账号已变化，请重新打开删除确认");
    return;
  }
  const confirmButton = document.querySelector("[data-confirm-delete-meal]");
  confirmButton.disabled = true;
  try {
    const deleted = await softDeleteMealBundle(db, deleteContext.mealId);
    if (!deleted) return;
    pendingDeleteMeal = null;
    await renderTodayPage();
    await renderHistoryPage();
    await renderSyncStatus();
    closeDialog(document.querySelector("#deleteMealDialog"));
    showToast("已删除餐食");
    const syncState = syncService?.getState();
    if (syncState?.accountId && navigator.onLine) syncService.syncNow().catch(() => {});
  } catch (error) {
    console.error(error);
    showToast("删除失败，请重试");
  } finally {
    confirmButton.disabled = false;
  }
}

async function renderSyncStatus(state = syncService?.getState()) {
  if (!db) return;
  const accountContext = currentAccountContext();
  const accountId = state?.accountId ?? activeAccountId;
  const operations = await listPendingOperations(db, accountId);
  if (!isCurrentAccountContext(accountContext)) return;
  const pendingMeals = new Set(operations.filter((operation) => operation.entityType === "meal").map((operation) => operation.entityId)).size;
  let label = pendingMeals > 0 ? `待同步 ${pendingMeals} 项` : "仅保存在这台设备";
  if (state?.reason === ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE) label = "本机保留 · 云端已删除";
  if (state?.reason === ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE_UNCONFIRMED) label = "本机保留 · 同步已暂停";
  if (state?.status === "syncing") label = "同步中";
  if (state?.status === "synced") label = "已同步";
  if (state?.status === "failed") label = pendingMeals > 0 ? `同步失败 · 待同步 ${pendingMeals} 项` : "同步失败";
  document.querySelectorAll(".sync-indicator").forEach((indicator) => {
    indicator.dataset.syncState = state?.status ?? "local_only";
    indicator.setAttribute("aria-label", `同步状态：${label}`);
    const labelNode = indicator.querySelector("span:last-child");
    if (labelNode) labelNode.textContent = label;
  });
  document.querySelector("#syncStatus").textContent = label;
}

pageTriggers.forEach((trigger) => {
  trigger.addEventListener("click", (event) => {
    if (trigger.matches("a")) event.preventDefault();
    setActivePage(trigger.dataset.pageTarget, { moveFocus: true });
  });
});

document.addEventListener("click", (event) => {
  const deleteMealButton = event.target.closest("[data-delete-meal]");
  if (deleteMealButton) {
    openDeleteMealConfirmation(deleteMealButton.dataset.mealId, deleteMealButton).catch((error) => {
      console.error(error);
      showToast("无法打开删除确认");
    });
    return;
  }
  const mealOpener = event.target.closest("[data-open-meal-drawer]");
  if (mealOpener) {
    openMealDrawer({ mealId: mealOpener.dataset.mealId || null, opener: mealOpener }).catch((error) => {
      console.error(error);
      showToast("无法打开餐食记录");
    });
    return;
  }
  const dayOpener = event.target.closest("[data-open-day-detail]");
  if (dayOpener) {
    openDayDetail(dayOpener.dataset.date, dayOpener).catch((error) => {
      console.error(error);
      showToast("无法打开单日详情");
    });
    return;
  }
  const namedDialogOpener = event.target.closest("[data-open-dialog]");
  if (namedDialogOpener) {
    if (namedDialogOpener.dataset.openDialog === "authDialog") {
      openAuthDialog(namedDialogOpener);
      return;
    }
    openDialog(document.getElementById(namedDialogOpener.dataset.openDialog), namedDialogOpener);
    return;
  }
  const foodCard = event.target.closest("[data-food-id]");
  if (foodCard) {
    openFoodDetail(foodCard.dataset.foodId, foodCard);
    return;
  }
  const foodFilter = event.target.closest("[data-food-filter]");
  if (foodFilter) {
    const flag = foodFilter.dataset.foodFilter;
    if (activeFoodFilters.has(flag)) activeFoodFilters.delete(flag);
    else activeFoodFilters.add(flag);
    foodFilter.setAttribute("aria-pressed", String(activeFoodFilters.has(flag)));
    foodFilter.classList.toggle("is-selected", activeFoodFilters.has(flag));
    renderFoodLibrary().catch(() => showToast("食材筛选暂时无法更新"));
    return;
  }
  const dataAction = event.target.closest("[data-confirm-data-action]");
  if (dataAction) {
    openDataAction(dataAction.dataset.confirmDataAction, dataAction);
    return;
  }
  const exportButton = event.target.closest("[data-export-data]");
  if (exportButton) {
    exportActiveData().catch(() => showToast("导出暂时无法完成"));
    return;
  }
  const conflictChoice = event.target.closest("[data-conflict-choice]");
  if (conflictChoice) {
    resolveConflict(conflictChoice.dataset.conflictChoice).catch(() => {});
    return;
  }
  const closeButton = event.target.closest("[data-close-dialog]");
  if (closeButton) closeDialog(closeButton.closest("dialog"));
});

document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeDialog(dialog);
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDialog(dialog);
  });
  dialog.addEventListener("close", () => {
    const pendingClose = dialogCloseTimers.get(dialog);
    if (pendingClose) window.clearTimeout(pendingClose);
    dialogCloseTimers.delete(dialog);
    dialog.classList.remove("is-closing");
    returnDialogFocus(dialog);
  });
});

document.querySelectorAll(".segmented-control:not(.smooth-control)").forEach((control) => {
  control.addEventListener("click", (event) => {
    const next = event.target.closest("button");
    if (!next) return;
    control.querySelectorAll("button").forEach((button) => {
      const selected = button === next;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  });
});

document.querySelector('[data-testid="history-month-view"]').addEventListener("click", () => {
  historyView = "month";
  if (selectedHistoryDate) historyCursor = parseLocalDate(selectedHistoryDate);
  renderHistoryPage().catch((error) => console.error(error));
});

document.querySelector('[data-testid="history-week-view"]').addEventListener("click", () => {
  historyView = "week";
  if (selectedHistoryDate) historyCursor = parseLocalDate(selectedHistoryDate);
  renderHistoryPage().catch((error) => console.error(error));
});

document.querySelector("[data-history-previous]").addEventListener("click", () => {
  const next = new Date(historyCursor);
  if (historyView === "month") next.setMonth(next.getMonth() - 1, 1);
  else next.setDate(next.getDate() - 7);
  historyCursor = next;
  selectedHistoryDate = null;
  renderHistoryPage().catch((error) => console.error(error));
});

document.querySelector("[data-history-next]").addEventListener("click", () => {
  const next = new Date(historyCursor);
  if (historyView === "month") next.setMonth(next.getMonth() + 1, 1);
  else next.setDate(next.getDate() + 7);
  historyCursor = next;
  selectedHistoryDate = null;
  renderHistoryPage().catch((error) => console.error(error));
});

document.querySelector("[data-confirm-delete-meal]").addEventListener("click", () => {
  confirmDeleteMeal().catch((error) => console.error(error));
});

mealDrawer.addEventListener("input", (event) => {
  if (!mealDraft) return;
  const field = event.target;
  const staticErrorKeys = {
    mealDate: "date",
    mealTime: "mealTime",
    milkTime: "milkFeed.feedTime",
    milkOffered: "milkFeed.offeredMl",
    milkConsumed: "milkFeed.consumedMl"
  };
  if (staticErrorKeys[field.name]) delete draftErrors[staticErrorKeys[field.name]];
  const milkDraftFields = {
    milkTime: "feedTime",
    milkOffered: "offeredMl",
    milkConsumed: "consumedMl"
  };
  if (milkDraftFields[field.name]) {
    const value = field.value;
    ensureMilkDraft();
    field.value = value;
    mealDraft.milkFeed[milkDraftFields[field.name]] = value;
    return;
  }
  if (field.name === "mealTitle") {
    mealDraft.title = field.value;
    mealDraft.titleTouched = true;
    return;
  }
  if (field.name === "mealNotes") mealDraft.notes = field.value;
  if (!field.dataset.entryField) return;
  const index = Number(field.dataset.entryIndex);
  const entry = mealDraft.entries[index];
  entry[field.dataset.entryField] = field.value;
  if (field.dataset.fieldKey) delete draftErrors[field.dataset.fieldKey];
  if (field.dataset.entryField === "foodName") {
    delete entry.foodId;
    entry.normalizedFoodName = normalizeFoodName(field.value);
    updateAutomaticTitle();
    const suggestions = mealDrawer.querySelector(`[data-food-suggestions="${index}"]`);
    suggestions.innerHTML = foodSuggestionMarkup(index, field.value);
    suggestions.hidden = false;
  }
});

mealDrawer.addEventListener("focusin", (event) => {
  if (event.target.dataset.entryField !== "foodName") return;
  const index = Number(event.target.dataset.entryIndex);
  const suggestions = mealDrawer.querySelector(`[data-food-suggestions="${index}"]`);
  suggestions.innerHTML = foodSuggestionMarkup(index, event.target.value);
  suggestions.hidden = false;
});

mealDrawer.addEventListener("change", (event) => {
  if (!mealDraft) return;
  const field = event.target;
  if (field.dataset.entryField) {
    const index = Number(field.dataset.entryIndex);
    if (field.dataset.entryField === "foodName") {
      resolveFoodSelection(index, mealDraft.entries[index].foodName);
      return;
    }
    mealDraft.entries[index][field.dataset.entryField] = field.type === "checkbox" ? field.checked : field.value;
    if (field.type === "checkbox") {
      syncStaticDraftFields();
      renderMealEntries();
    }
  }
});

mealDrawer.addEventListener("click", (event) => {
  if (!mealDraft) return;
  const add = event.target.closest('[data-testid="add-food-entry"]');
  if (add) {
    addFoodEntry();
    return;
  }
  const remove = event.target.closest("[data-remove-entry]");
  if (remove) {
    syncStaticDraftFields();
    mealDraft.entries.splice(Number(remove.dataset.removeEntry), 1);
    mealDraft.entries = mealDraft.entries.map(entryFromNewDraft);
    updateAutomaticTitle();
    renderMealEntries();
    return;
  }
  const removeMilk = event.target.closest("[data-remove-milk]");
  if (removeMilk) {
    removeMilkDraft();
    return;
  }
  const selectFood = event.target.closest("[data-select-food]");
  if (selectFood) {
    resolveFoodSelection(Number(selectFood.dataset.entryIndex), selectFood.dataset.selectFood);
    return;
  }
  const preference = event.target.closest("[data-set-preference]");
  if (preference) {
    const index = Number(preference.dataset.entryIndex);
    mealDraft.entries[index].preference = preference.dataset.setPreference;
    delete draftErrors[`entries.${index}.preference`];
    const control = preference.closest(".preference-control");
    control.querySelectorAll("button").forEach((button) => {
      const selected = button === preference;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    const error = preference.closest(".choice-fieldset").querySelector(".field-error");
    if (error) {
      error.textContent = "";
      error.hidden = true;
    }
    return;
  }
  const feedingEase = event.target.closest("[data-set-feeding-ease]");
  if (feedingEase) {
    const index = Number(feedingEase.dataset.entryIndex);
    const level = feedingEase.dataset.setFeedingEase;
    mealDraft.entries[index].feedingEase = level;
    mealDraft.entries[index].isSmooth = level === "顺利";
    const control = feedingEase.closest(".smooth-control");
    control.querySelectorAll("button").forEach((button) => {
      const selected = button === feedingEase;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    if (level !== "顺利") {
      const shell = feedingEase.closest("[data-food-entry]");
      shell.querySelector(".entry-advanced").hidden = false;
      shell.querySelector("[data-show-observation]")?.remove();
    }
    return;
  }
  const showObservation = event.target.closest("[data-show-observation]");
  if (showObservation) {
    syncStaticDraftFields();
    mealDraft.entries[Number(showObservation.dataset.showObservation)].advancedOpen = true;
    renderMealEntries();
  }
});

mealForm.addEventListener("submit", saveMealFromDrawer);
document.querySelector("#foodFlagsForm").addEventListener("submit", saveFoodFlags);
document.querySelector("#authForm").addEventListener("submit", submitAuth);
document.querySelector("#dataActionForm").addEventListener("submit", submitDataAction);
document.querySelector('[data-testid="food-search"]').addEventListener("input", () => {
  renderFoodLibrary().catch(() => {});
});
document.querySelector('[data-testid="sync-now"]').addEventListener("click", (event) => {
  if (event.currentTarget.dataset.canSync !== "true") {
    showToast(syncService.isConfigured() ? "请先登录后再同步" : "当前仅保存在这台设备");
    return;
  }
  const accountContext = currentAccountContext();
  const action = event.currentTarget.dataset.syncAction === "resume"
    ? syncService.resumeCloudSync(accountContext)
    : syncService.syncNow();
  action.then((state) => {
    if (state?.status === "conflict") return openPendingConflict(event.currentTarget);
    return renderSettings(state);
  }).catch(() => showToast("同步暂时无法完成"));
});
document.querySelector('[data-testid="sign-out"]').addEventListener("click", () => {
  syncService.signOut().then((state) => Promise.all([
    renderTodayPage(), renderHistoryPage(), renderFoodLibrary(), renderSyncStatus(state), renderSettings(state)
  ])).catch(() => showToast("退出登录暂时无法完成"));
});

function refreshAccountUi(state = syncService?.getState()) {
  return Promise.all([
    renderTodayPage(),
    renderHistoryPage(),
    renderFoodLibrary(),
    renderSyncStatus(state),
    renderSettings(state)
  ]);
}

function handleSyncStateChange(state) {
  const nextAccountId = state.accountId ?? "local";
  const nextAuthenticatedAccountId = state.authenticatedAccountId ?? null;
  const identityChanged = nextAccountId !== activeAccountId || nextAuthenticatedAccountId !== authenticatedAccountId;
  activeAccountId = nextAccountId;
  authenticatedAccountId = nextAuthenticatedAccountId;
  if (identityChanged) invalidateAccountUiState();
  refreshAccountUi(state).catch(() => {});
  if (state.status === "conflict") {
    openPendingConflict(document.querySelector('[data-testid="sync-now"]')).catch(() => {});
  }
}

async function initializeApp() {
  setCurrentDate();
  setActivePage("today");
  db = await openObservationDb();
  syncService = createSyncService({
    db,
    client: globalThis.FEEDING_SYNC_CLIENT ?? null,
    onStateChange: handleSyncStateChange,
    onDataChange: () => refreshAccountUi().catch(() => {})
  });
  await renderTodayPage();
  await syncService.initialize();
  await Promise.all([renderSyncStatus(), renderSettings()]);
  document.body.dataset.appReady = "true";
}

initializeApp().catch((error) => {
  console.error(error);
  showToast("本地记录暂时无法读取");
  document.body.dataset.appReady = "error";
});

window.observationShell = Object.freeze({ setActivePage, openDialog, showToast });
window.observationApp = Object.freeze({
  openMealDrawer,
  renderMealEntries,
  saveMealFromDrawer,
  renderTodayPage,
  renderHistoryPage,
  renderMonthGrid,
  renderWeekTimeline,
  openDayDetail,
  renderFoodLibrary,
  renderSettings,
  openAuthDialog,
  renderConflictDialog
});
