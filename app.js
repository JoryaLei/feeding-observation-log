const PAGE_NAMES = {
  today: "今天",
  history: "历史",
  foods: "食材库",
  settings: "设置",
};

const pagePanels = [...document.querySelectorAll("[data-page-panel]")];
const pageTriggers = [...document.querySelectorAll("[data-page-target]")];
const dialogOpeners = new WeakMap();
const dialogCloseTimers = new WeakMap();
const DRAWER_TRANSITION_MS = 180;
let toastTimer = 0;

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
}

function setCurrentDate() {
  const today = new Date();
  const dateLabel = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(today);
  const dateLine = document.querySelector("#today-date");
  if (dateLine) dateLine.textContent = dateLabel.replace("星期", " · 星期");
}

function setMealDefaults() {
  const now = new Date();
  const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const localTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const dateInput = document.querySelector('#mealDrawer input[name="mealDate"]');
  const timeInput = document.querySelector('#mealDrawer input[name="mealTime"]');
  if (dateInput) dateInput.value = localDate;
  if (timeInput) timeInput.value = localTime;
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

function openDayDetail(opener) {
  const mobileLayout = window.matchMedia("(max-width: 720px)").matches;
  if (mobileLayout) {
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
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2600);
}

pageTriggers.forEach((trigger) => {
  trigger.addEventListener("click", (event) => {
    if (trigger.matches("a")) event.preventDefault();
    setActivePage(trigger.dataset.pageTarget, { moveFocus: true });
  });
});

document.addEventListener("click", (event) => {
  const mealOpener = event.target.closest("[data-open-meal-drawer]");
  if (mealOpener) {
    setMealDefaults();
    openDialog(document.querySelector("#mealDrawer"), mealOpener);
    return;
  }

  const dayOpener = event.target.closest("[data-open-day-detail]");
  if (dayOpener) {
    openDayDetail(dayOpener);
    return;
  }

  const namedDialogOpener = event.target.closest("[data-open-dialog]");
  if (namedDialogOpener) {
    openDialog(document.getElementById(namedDialogOpener.dataset.openDialog), namedDialogOpener);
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

document.querySelectorAll(".segmented-control").forEach((control) => {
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

setCurrentDate();
setActivePage("today");

window.observationShell = Object.freeze({
  setActivePage,
  openDialog,
  showToast,
});
