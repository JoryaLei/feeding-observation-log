# BLW 辅食计划 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将现有本地辅食原型改造成以“今天怎么喂”为核心、具备准备度分流、完整周计划、BLW 安全指导和记录后调整的 6-7 月龄辅食助手。

**Architecture:** 保持零依赖的静态 HTML/CSS/JavaScript 应用。把当前过大的 `app.js` 拆为计划数据、纯规则、本地存储和 DOM 渲染四个边界；所有医疗风险判断由显式表单字段和固定规则驱动，绝不从自由文本诊断。

**Tech Stack:** 原生 HTML、CSS、现代浏览器 JavaScript、`localStorage`、原生 `<dialog>`、Python 静态服务器、浏览器自动化和自包含的 HTML 测试页。

## Global Constraints

- 首次使用必须完成宝宝档案和准备度评估；未完成时不得显示可执行的新增食材或 BLW 推进计划。
- MVP 只面向 6-7 月龄辅食起步阶段；长期 6-24 月龄方向不在本次实现。
- 不提供诊断、急救处置教学、精确营养计算、图片识别、购物/库存、多宝宝或多照护者协作。
- 计划理由须引用中国营养学会、国家卫健委、AAP、ESPGHAN、美国《2020-2025 膳食指南》的共同原则，并明确不替代本地专业医疗意见。
- 风险状态优先于所有自动计划；出现风险记录后不得自动新增食材。
- 继续保存旧 localStorage 键；迁移只能复制和规范化数据，不能删除旧数据或历史记录。
- 不新增 npm、打包器或服务器依赖；本机没有可调用的 `node`，测试用浏览器测试页和 Python 静态服务器运行。
- 手机关键触控目标最小为 44x44px；所有图标按钮必须有可访问名称和工具提示；不能只用颜色表达风险。
- 正文不以视口宽度缩放，所有桌面/手机文字均不得重叠或被裁切；尊重 `prefers-reduced-motion`。

---

## File Structure

| 文件 | 责任 |
| --- | --- |
| `feeding-data.js` | 7 日初始菜单、食材元数据、指南标识、图片及图像失败回退文案 |
| `feeding-rules.js` | 无 DOM、无存储的准备度分流、周计划、记录调整和安排理由规则 |
| `storage.js` | 版本化 `localStorage` 读取、旧键迁移、序列化和失败回退 |
| `app.js` | 状态初始化、页面渲染、抽屉与表单事件、可访问反馈 |
| `index.html` | 首次引导、今日教练、周计划、记录、抽屉与导航语义结构 |
| `styles.css` | 视觉 token、响应式布局、焦点、动效、组件状态 |
| `assets/foods/*.webp` | 可辨识食材图：米粉、南瓜、牛肉、牛油果 |
| `tests/feeding-rules.html` | 在浏览器中执行的零依赖规则与迁移测试页 |

所有浏览器脚本以此顺序放在 `index.html` 尾部：`feeding-data.js`、`feeding-rules.js`、`storage.js`、`app.js`。前三者分别挂载 `window.FeedingData`、`window.FeedingRules`、`window.FeedingStorage`；`app.js` 只使用这三个公开对象。

## Shared Interfaces

```js
// feeding-rules.js
window.FeedingRules = {
  evaluateReadiness(assessment, profile),
  createWeekPlan({ weekStart, previousPlan, previousRecords, mode }),
  evaluateRecord(record),
  applyPlanRestrictions(plan, adjustment),
  buildWhyText(item, mode)
};

// storage.js
window.FeedingStorage = {
  loadAppState(storage),
  saveAppState(storage, state),
  createEmptyState()
};

// evaluateReadiness return value
// { mode: "full" | "spoon_only" | "hold", reasonCodes: string[] }

// evaluateRecord return value
// { level: "continue" | "adapt" | "pause", ruleId: string, reason: string, effect: string, nextStep: string, previousPlan?: planItem[] }
```

### Task 1: Add Food Data and Testable Feeding Rules

**Files:**
- Create: `feeding-data.js`
- Create: `feeding-rules.js`
- Create: `tests/feeding-rules.html`
- Modify: `index.html:387-388`

**Interfaces:**
- Consumes: no application modules; test fixture objects declared in this task.
- Produces: `window.FeedingData`, all five `window.FeedingRules` functions, and a browser test page used by every later task.

- [ ] **Step 1: Write the failing readiness and adjustment tests**

Create `tests/feeding-rules.html` with this test harness and cases before creating `feeding-rules.js`:

```html
<!doctype html>
<meta charset="utf-8">
<title>辅食规则测试</title>
<script src="../feeding-data.js"></script>
<script src="../feeding-rules.js"></script>
<main id="results" aria-live="polite"></main>
<script>
  const profile = { birthDate: "2026-01-01", isPreterm: false, allergyStatus: "暂无已知过敏" };
  const full = { completedAt: "2026-07-26T00:00:00.000Z", readiness: { sitUpright: true, headControl: true, foodInterest: true, swallow: true, handToMouth: true }, blwSafety: { selfGrasp: true, supervised: true, caregiverUnderstandsTexture: true }, risks: { growthConcern: "none", swallowConcern: "none", medicalAdvice: "none", severeEczemaOrKnownAllergy: "none", acuteIllness: "none" } };
  const cases = [
    ["all signals returns full", () => FeedingRules.evaluateReadiness(full, profile).mode === "full"],
    ["missing grasp returns spoon_only", () => FeedingRules.evaluateReadiness({ ...full, blwSafety: { ...full.blwSafety, selfGrasp: false } }, profile).mode === "spoon_only"],
    ["medical concern returns hold", () => FeedingRules.evaluateReadiness({ ...full, risks: { ...full.risks, medicalAdvice: "yes" } }, profile).mode === "hold"],
    ["rash pauses new foods", () => FeedingRules.evaluateRecord({ acceptance: "partial", observations: { rash: true } }).level === "pause"],
    ["one refusal adapts instead of pausing", () => FeedingRules.evaluateRecord({ acceptance: "refused", observations: {} }).level === "adapt"]
  ];
  const failures = cases.filter(([, run]) => !run());
  document.querySelector("#results").dataset.summary = `${cases.length - failures.length} passed, ${failures.length} failed`;
  document.querySelector("#results").textContent = document.querySelector("#results").dataset.summary;
</script>
```

- [ ] **Step 2: Run the test page to verify it fails**

Run: `python3 -m http.server 4173 --directory .`

Open `http://127.0.0.1:4173/tests/feeding-rules.html` in the in-app browser.

Expected: browser console reports `FeedingRules is not defined`; `#results[data-summary]` is absent because the rules module does not exist.

- [ ] **Step 3: Implement immutable plan data and the minimal rules module**

Create `feeding-data.js` with immutable first-week data. Each item must carry tag, safety and explainability fields rather than only display strings:

```js
(function (global) {
  const firstWeek = [
    { day: 0, tag: "新食材 D1", food: "强化婴儿米粉", amount: "1-2 小勺", texture: "能挂在勺上的厚糊", shape: "勺喂", isNewFood: true, blwMode: "spoon_only", safetyNotes: ["直立坐姿", "成人全程看护", "不强迫进食"], observe: ["皮疹", "呕吐", "便便", "疲劳"], guidelineRefs: ["CN-7-24-iron", "AAP-responsive"], image: { src: "assets/foods/iron-cereal.webp", alt: "一小碗冲调好的强化婴儿米粉", fallback: "强化婴儿米粉" } },
    { day: 1, tag: "复试 D2", food: "强化婴儿米粉", amount: "按接受度维持 1-2 小勺", texture: "能挂在勺上的厚糊", shape: "勺喂", isNewFood: false, blwMode: "spoon_only", safetyNotes: ["直立坐姿", "成人全程看护", "不强迫进食"], observe: ["接受度", "吞咽", "便便"], guidelineRefs: ["CN-7-24-observe"], image: { src: "assets/foods/iron-cereal.webp", alt: "一小碗冲调好的强化婴儿米粉", fallback: "强化婴儿米粉" } }
  ];
  global.FeedingData = { firstWeek: firstWeek };
})(window);
```

Create `feeding-rules.js` with the public API and the required priority order:

```js
(function (global) {
  const hasYes = (risks) => Object.values(risks || {}).includes("yes");
  const allTrue = (value) => Object.values(value || {}).every(Boolean);

  function evaluateReadiness(assessment, profile) {
    if (!assessment || !assessment.completedAt || !profile || !profile.birthDate) return { mode: "hold", reasonCodes: ["assessment_incomplete"] };
    if (hasYes(assessment.risks)) return { mode: "hold", reasonCodes: ["professional_review"] };
    if (!allTrue(assessment.readiness)) return { mode: "hold", reasonCodes: ["readiness_not_met"] };
    if (!allTrue(assessment.blwSafety)) return { mode: "spoon_only", reasonCodes: ["blw_safety_not_met"] };
    return { mode: "full", reasonCodes: [] };
  }

  function evaluateRecord(record) {
    const observed = record.observations || {};
    if (observed.coughing || observed.swallowDifficulty || observed.rash || observed.vomiting || observed.diarrhea) return { level: "pause", ruleId: "safety_observation", reason: "记录到需要关注的安全或身体反应。", effect: "本周停止新增食材和质地推进。", nextStep: "保留记录；明显、反复或严重时咨询专业人士。" };
    if (observed.fatigue || observed.illness) return { level: "adapt", ruleId: "low_readiness_today", reason: "宝宝今天疲劳或不舒服。", effect: "当天不推进，保留熟悉食物。", nextStep: "恢复后重新确认准备度。" };
    if (record.acceptance === "refused") return { level: "adapt", ruleId: "single_refusal", reason: "一次拒绝不代表不喜欢该食物。", effect: "减少量级并重复熟悉食物。", nextStep: "下次从少量、较熟悉的质地开始。" };
    return { level: "continue", ruleId: "stable_observation", reason: "本次没有需要暂停的观察。", effect: "保持当前观察节奏。", nextStep: "完成观察窗口后再考虑下一种食材。" };
  }

  function applyPlanRestrictions(plan, adjustment) { return plan.map((item) => adjustment.level === "pause" && item.isNewFood ? { ...item, tag: "暂缓新增", isNewFood: false } : item); }
  function createWeekPlan({ weekStart, mode }) { return (global.FeedingData.firstWeek || []).map((item) => { const date = new Date(`${weekStart}T00:00:00`); date.setDate(date.getDate() + item.day); return { ...item, date: date.toISOString().slice(0, 10), blwMode: mode === "full" ? item.blwMode : "spoon_only" }; }); }
  function buildWhyText(item, mode) { return mode === "full" ? `今天是${item.tag}，用${item.texture}观察接受度与安全。` : `当前先以${item.shape}和${item.texture}为主，暂不推进手抓食物。`; }
  global.FeedingRules = { evaluateReadiness, createWeekPlan, evaluateRecord, applyPlanRestrictions, buildWhyText };
})(window);
```

- [ ] **Step 4: Add both module scripts and rerun the tests**

Replace the final application script line in `index.html` with:

```html
<script src="./feeding-data.js"></script>
<script src="./feeding-rules.js"></script>
<script src="./storage.js"></script>
<script src="./app.js"></script>
```

Refresh `http://127.0.0.1:4173/tests/feeding-rules.html`.

Expected: `#results[data-summary="5 passed, 0 failed"]` is present and the browser console is clean.

- [ ] **Step 5: Commit the rules boundary**

```bash
git add feeding-data.js feeding-rules.js index.html tests/feeding-rules.html
git commit -m "feat: add feeding decision rules"
```

### Task 2: Add Versioned Local Storage and Preserve Existing Data

**Files:**
- Create: `storage.js`
- Modify: `tests/feeding-rules.html`
- Modify: `app.js:1-310`

**Interfaces:**
- Consumes: `window.FeedingRules.evaluateReadiness(assessment, profile)`.
- Produces: `FeedingStorage.createEmptyState()`, `FeedingStorage.loadAppState(storage)`, `FeedingStorage.saveAppState(storage, state)`.

- [ ] **Step 1: Add a failing old-key migration test**

Add `<script src="../storage.js"></script>` after the rules script, then append this case before the harness computes `failures` in `tests/feeding-rules.html`:

```js
const fakeStorage = (() => {
  const values = { "baby-profile-v3": JSON.stringify({ babyName: "小满", birthDate: "2026-01-01" }), "feeding-records-v3": JSON.stringify([{ id: "legacy-1", date: "2026-07-20", acceptance: "愿意尝试", notes: "无异常" }]) };
  return { getItem: (key) => values[key] || null, setItem: (key, value) => { values[key] = value; }, values };
})();
cases.push(["legacy data migrates without deletion", () => {
  const state = FeedingStorage.loadAppState(fakeStorage);
  return state.profile.babyName === "小满" && state.records[0].acceptance === "accepted" && fakeStorage.values["baby-profile-v3"];
}]);
```

- [ ] **Step 2: Run the test page to verify the migration test fails**

Refresh `http://127.0.0.1:4173/tests/feeding-rules.html`.

Expected: console reports `FeedingStorage is not defined` and the migration case does not pass.

- [ ] **Step 3: Implement the state schema and migration**

Create `storage.js` with a single v4 key and non-destructive migration:

```js
(function (global) {
  const APP_KEY = "feeding-app-v4";
  const json = (storage, key, fallback) => { try { const raw = storage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; } };
  const createEmptyState = () => ({ profile: { babyName: "", birthDate: "", isPreterm: false, feedingMode: "mixed", allergyStatus: "暂无已知过敏" }, assessment: { completedAt: null, readiness: { sitUpright: false, headControl: false, foodInterest: false, swallow: false, handToMouth: false }, blwSafety: { selfGrasp: false, supervised: false, caregiverUnderstandsTexture: false }, risks: { growthConcern: "none", swallowConcern: "none", medicalAdvice: "none", severeEczemaOrKnownAllergy: "none", acuteIllness: "none" } }, plans: {}, records: [], adjustments: [] });
  const mapAcceptance = (value) => value === "愿意尝试" ? "accepted" : value === "拒绝或哭闹" ? "refused" : "partial";
  function loadAppState(storage) {
    const saved = json(storage, APP_KEY, null);
    if (saved) return saved;
    const state = createEmptyState();
    state.profile = { ...state.profile, ...json(storage, "baby-profile-v3", {}) };
    state.records = json(storage, "feeding-records-v3", []).map((record) => ({ ...record, acceptance: mapAcceptance(record.acceptance), observations: {} }));
    state.plans = json(storage, "weekly-feeding-plans-v2", {});
    state.adjustments = json(storage, "feeding-plan-adjustments-v1", []);
    return state;
  }
  function saveAppState(storage, state) { storage.setItem(APP_KEY, JSON.stringify(state)); }
  global.FeedingStorage = { createEmptyState, loadAppState, saveAppState };
})(window);
```

At the top of `app.js`, replace direct reads of five legacy keys with `const state = FeedingStorage.loadAppState(window.localStorage);`. Replace every legacy `save*` helper with a single `saveState()` that calls `FeedingStorage.saveAppState(window.localStorage, state)`.

- [ ] **Step 4: Run migration and rendering checks**

Refresh the test page and open `http://127.0.0.1:4173/` after preloading the legacy fixture in browser localStorage.

Expected: `#results[data-summary="6 passed, 0 failed"]`; the old profile and record are visible in the app; legacy keys remain present; v4 exists after the first `saveState()` call.

- [ ] **Step 5: Commit data preservation**

```bash
git add storage.js app.js tests/feeding-rules.html
git commit -m "feat: migrate feeding data to v4 state"
```

### Task 3: Gate First Use With Profile and Readiness Assessment

**Files:**
- Modify: `index.html:42-130,156-290`
- Modify: `app.js:310-390,729-769`
- Modify: `styles.css:1-350,851-980`
- Modify: `tests/feeding-rules.html`

**Interfaces:**
- Consumes: `FeedingRules.evaluateReadiness(assessment, profile)` and `FeedingStorage.saveAppState(storage, state)`.
- Produces: `renderOnboarding()`, `saveProfileFromForm(form)`, `saveAssessmentFromForm(form)`, and a DOM `data-mode` attribute whose values are `full`, `spoon_only`, or `hold`.

- [ ] **Step 1: Add a failing browser assertion for the initial gate**

Add this test case to `tests/feeding-rules.html`:

```js
cases.push(["blank assessment is held", () => FeedingRules.evaluateReadiness(FeedingStorage.createEmptyState().assessment, profile).reasonCodes[0] === "assessment_incomplete"]);
```

Add an app QA assertion in the browser automation script used for this task:

```js
const blocked = await page.locator("[data-onboarding]").isVisible();
const executableCardCount = await page.locator("[data-today-coach]").count();
if (!blocked || executableCardCount !== 0) throw new Error("Blank user can access a feeding plan");
```

- [ ] **Step 2: Verify the current home page fails the first-use gate**

Clear `feeding-app-v4` and legacy keys in the browser, reload `/`, and run the assertion.

Expected: failure because the current home page renders the weekly plan before a completed assessment.

- [ ] **Step 3: Implement the two-step onboarding flow and explicit result states**

Replace the top of `#page-home` with an initially empty onboarding region and the protected today region:

```html
<section id="onboarding" data-onboarding aria-labelledby="onboardingTitle"></section>
<section id="todayCoach" data-today-coach hidden aria-labelledby="todayTitle"></section>
```

Implement the state switch in `app.js`:

```js
function renderOnboarding() {
  const result = FeedingRules.evaluateReadiness(state.assessment, state.profile);
  const complete = Boolean(state.assessment.completedAt && state.profile.birthDate);
  $("#onboarding").hidden = complete;
  $("#todayCoach").hidden = !complete;
  document.documentElement.dataset.mode = result.mode;
  if (!complete) $("#onboarding").innerHTML = state.profile.birthDate ? readinessStepMarkup() : profileStepMarkup();
  return result;
}

function saveAssessmentFromForm(form) {
  state.assessment = { completedAt: new Date().toISOString(), readiness: readReadiness(form), blwSafety: readBlwSafety(form), risks: readRisks(form) };
  saveState();
  renderAll();
}
```

For `hold`, render risk reason plus “更新评估”; do not render a meal, an add-plan action or a restore-plan action. For `spoon_only`, render a meal but set the visible instruction to “暂不手抓，先以勺喂和更软质地为主”. For `full`, render a meal and its conservative hand-held serving guidance.

- [ ] **Step 4: Verify all three result states**

Run the test page and exercise the app with three fixtures: full signals, full readiness with `selfGrasp: false`, and `medicalAdvice: "yes"`.

Expected: test page reports `7 passed, 0 failed`; the app root exposes `data-mode="full"`, `data-mode="spoon_only"`, and `data-mode="hold"` respectively; only `full` exposes BLW serving guidance; `hold` exposes no executable meal.

- [ ] **Step 5: Commit the first-use gate**

```bash
git add index.html app.js styles.css tests/feeding-rules.html
git commit -m "feat: gate plans behind readiness assessment"
```

### Task 4: Build the Today Coach and Complete Weekly Plan

**Files:**
- Modify: `feeding-data.js`
- Modify: `feeding-rules.js`
- Modify: `index.html:42-130,361-386`
- Modify: `app.js:391-474,721-769`
- Modify: `styles.css:351-850,981-1705`
- Create: `assets/foods/iron-cereal.webp`
- Create: `assets/foods/pumpkin.webp`
- Create: `assets/foods/beef.webp`
- Create: `assets/foods/avocado.webp`

**Interfaces:**
- Consumes: `FeedingData.firstWeek`, `FeedingRules.createWeekPlan(args)`, `FeedingRules.buildWhyText(item, mode)`.
- Produces: each `planItem` has `date`, `tag`, `food`, `texture`, `shape`, `isNewFood`, `blwMode`, `safetyNotes`, `observe`, `guidelineRefs`, `image`, and `why`.

- [ ] **Step 1: Add a failing seven-day plan and review-day test**

Add these exact cases:

```js
const generatedWeek = FeedingRules.createWeekPlan({ weekStart: "2026-07-20", mode: "full" });
cases.push(["week has seven dated items", () => generatedWeek.length === 7 && generatedWeek[6].date === "2026-07-26"]);
cases.push(["last day is review day", () => generatedWeek[6].tag === "复盘日" && generatedWeek[6].isNewFood === false]);
```

- [ ] **Step 2: Verify the current data lacks the seven-day plan contract**

Refresh the test page.

Expected: both cases fail because Task 1 intentionally defines only the first two observation days.

- [ ] **Step 3: Implement seven controlled plan tags and reusable today rendering**

Expand `FeedingData.firstWeek` to seven items in this exact progression: days 0-2 are `强化婴儿米粉` with tags `新食材 D1`、`复试 D2`、`复试 D3`; days 3-5 are `南瓜泥` with the same three tags; day 6 is `复盘日` with `food: "本周已稳定且接受度较好的食物"`, `isNewFood: false`, and `blwMode: "spoon_only"`. Every item must include `why`, `guidelineRefs`, `safetyNotes`, `observe`, `image` and its correct `day` index. Use the following template in `buildWhyText`:

```js
function buildWhyText(item, mode) {
  if (item.tag === "复盘日") return "今天不新增食材或质地，只复看本周记录并提供已稳定的食物。";
  if (item.tag === "暂缓新增") return "记录中出现需要关注的情况，本周先不新增食材或推进质地。";
  if (mode === "spoon_only") return `今天继续${item.food}，以${item.texture}勺喂，等待手抓准备信号更稳定。`;
  return `今天是${item.tag}，只围绕${item.food}观察接受度和安全反应。`;
}
```

Render the same plan object in both places:

```js
function getTodayItem(plan) { return plan.find((item) => item.date === dateKey(new Date())) || plan[0]; }
function renderTodayCoach(plan, mode) { $("#todayCoach").innerHTML = todayCoachMarkup(getTodayItem(plan), mode); }
function renderWeeklyPlan(plan, mode) { $("#weeklyPlanBoard").innerHTML = plan.map((item) => weeklyItemMarkup(item, mode)).join(""); }
```

The today markup must show food, amount, texture, shape, one safety line, observation points, an expanded “为什么这样安排” section, and a button to record. The weekly timeline must show all seven days, their controlled tags, and a link to the existing detail dialog. Turn the detail dialog into a mobile bottom sheet at narrow widths; it must expose cooking steps, safety details and guideline references.

Generate the four `assets/foods/*.webp` images as isolated, clearly visible food on a neutral plate or bowl. Add `onerror` handling in the image markup:

```html
<img src="${item.image.src}" alt="${item.image.alt}" onerror="this.replaceWith(Object.assign(document.createElement('span'), { className: 'food-image-fallback', textContent: '${item.image.fallback}' }))">
```

- [ ] **Step 4: Verify today/week consistency and responsive layout**

Open the app at 390px and 1440px. Compare the today item with the matching weekly item.

Expected: same food, tag and `why` text; 390px uses one scrolling page with no horizontal overflow; 1440px shows a 320px weekly preview beside the today coach; image failure leaves food name and serving instructions visible.

- [ ] **Step 5: Commit the core planning experience**

```bash
git add feeding-data.js feeding-rules.js index.html app.js styles.css assets/foods
git commit -m "feat: add today coach and weekly feeding timeline"
```

### Task 5: Record Meals and Apply Safe, Explainable Adjustments

**Files:**
- Modify: `index.html:88-130,345-360`
- Modify: `app.js:562-720,729-769`
- Modify: `feeding-rules.js`
- Modify: `styles.css:487-730,1110-1705`
- Modify: `tests/feeding-rules.html`

**Interfaces:**
- Consumes: `FeedingRules.evaluateRecord(record)` and `FeedingRules.applyPlanRestrictions(plan, adjustment)`.
- Produces: persisted `record` and `adjustment` objects as defined in Shared Interfaces; `renderAdjustment(adjustment)` shows reason, effect and next step.

- [ ] **Step 1: Add a failing record-drawer control audit**

Add this browser assertion before replacing the existing quick-record form:

```js
const requiredRecordControls = ["recordAmount", "recordAcceptance", "coughing", "swallowDifficulty", "rash", "vomiting", "diarrhea", "fatigue", "illness"];
const missingRecordControls = requiredRecordControls.filter((name) => !document.querySelector(`[name="${name}"]`));
if (missingRecordControls.length) throw new Error(`Missing record controls: ${missingRecordControls.join(", ")}`);
```

- [ ] **Step 2: Run the audit to verify the current record form fails**

Open the current home page and run the assertion in the browser console.

Expected: it throws because the current record form has only free-text notes and no structured observation controls.

- [ ] **Step 3: Implement the four-field record drawer and adjustment persistence**

Replace the free-text quick record fields with this record contract:

```js
function readRecord(form, planItemId) {
  return {
    id: newId(), planItemId, date: form.elements.recordDate.value, amount: form.elements.recordAmount.value,
    acceptance: form.elements.recordAcceptance.value,
    observations: {
      coughing: form.elements.coughing.checked, swallowDifficulty: form.elements.swallowDifficulty.checked,
      rash: form.elements.rash.checked, vomiting: form.elements.vomiting.checked,
      diarrhea: form.elements.diarrhea.checked, fatigue: form.elements.fatigue.checked, illness: form.elements.illness.checked
    },
    note: form.elements.recordNotes.value.trim(), createdAt: new Date().toISOString()
  };
}

function saveRecord(record) {
  const result = FeedingRules.evaluateRecord(record);
  const adjustment = { id: newId(), recordId: record.id, ...result, previousPlan: structuredClone(state.plans[weekKey()] || []), status: "active", createdAt: new Date().toISOString() };
  state.records.unshift(record);
  state.adjustments.unshift(adjustment);
  if (adjustment.level === "pause") state.plans[weekKey()] = FeedingRules.applyPlanRestrictions(getActivePlan(), adjustment);
  saveState();
  renderAll();
}
```

Use radio controls for `accepted`, `partial`, `refused`; use labelled checkboxes for the seven observations; leave note optional. The drawer heading is “记录这次喂养”. Render `continue` as a normal completion message, `adapt` as a persistent in-content suggestion, and `pause` as a blocking risk bar. Only `adapt` exposes “撤销本次调整”; `pause` has no undo control. Implement the reversible handler as follows:

```js
function undoAdaptation(adjustmentId) {
  const adjustment = state.adjustments.find((item) => item.id === adjustmentId && item.level === "adapt" && item.status === "active");
  if (!adjustment) return;
  state.plans[weekKey()] = structuredClone(adjustment.previousPlan);
  adjustment.status = "undone";
  saveState();
  renderAll();
}
```

- [ ] **Step 4: Verify persistence, pause behavior and keyboard dismissal**

Record one stable meal, one refusal, and one record with `rash`. Reload after each save.

Expected: stable keeps the schedule, refusal changes the next instruction to smaller/familiar food, rash changes future new-food entries to `暂缓新增`; all results survive reload. Open the drawer from the today card, press Escape, and verify focus returns to that card’s record button.

- [ ] **Step 5: Commit records and adjustments**

```bash
git add index.html app.js feeding-rules.js styles.css tests/feeding-rules.html
git commit -m "feat: adjust feeding plans from meal records"
```

### Task 6: Apply the Consumer Product Visual System and Validate All States

**Files:**
- Modify: `index.html:12-42,294-335,387-388`
- Modify: `styles.css:1-1705`
- Modify: `app.js:358-505`
- Modify: `tests/feeding-rules.html`

**Interfaces:**
- Consumes: `document.documentElement.dataset.mode`, today coach markup, weekly timeline markup and persisted adjustments.
- Produces: four stable navigation labels (`今天`, `周计划`, `记录`, `宝宝`), semantic state styles, accessibility feedback, and visual QA screenshots.

- [ ] **Step 1: Add a failing visual state audit to the test page**

Add an assertion script after loading the app in a browser QA page:

```js
const root = document.documentElement;
const badMode = !["full", "spoon_only", "hold"].includes(root.dataset.mode);
const unlabeledButtons = [...document.querySelectorAll("button")].filter((button) => button.querySelector("svg") && !button.getAttribute("aria-label") && !button.title);
const legacyWhiteboard = document.querySelector(".sticky-note, .board-panel[style*='grid']");
if (badMode || unlabeledButtons.length || legacyWhiteboard) throw new Error("Mode semantics, icon labeling, or legacy whiteboard styling is incomplete");
```

- [ ] **Step 2: Run the audit against the current visual system**

Open the app with each readiness fixture at 390px and 1440px.

Expected: audit or visual inspection fails because the current Miro-branded sticky notes, whiteboard grid, four-page “发现” navigation and oversized rounded cards do not implement the agreed information hierarchy.

- [ ] **Step 3: Replace visual tokens, navigation and accessibility states**

Replace the root token block with these values and map every component to them:

```css
:root {
  --canvas: #F7FAF8;
  --ink: #173B32;
  --muted: #52636A;
  --line: #C9D8D0;
  --safe: #DDECE3;
  --caution: #E8B74C;
  --danger: #A9433F;
  --radius: 8px;
  --shadow: 0 8px 22px rgba(23, 59, 50, 0.10);
  font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
h1, h2, .meal-name { font-family: "Songti SC", STSong, serif; letter-spacing: 0; }
```

Remove the Miro grid background, sticky-note classes and `发现` navigation button. Use `今天`, `周计划`, `记录`, `宝宝` on both desktop and mobile navigation. Render status with a visible icon and text, for example:

```html
<p class="status-line status-line--hold"><span aria-hidden="true">!</span><strong>暂停新增</strong><span>记录到需要关注的情况。</span></p>
```

Set `.primary-action`, `.icon-button`, record controls and bottom navigation items to `min-width: 44px; min-height: 44px`. Add `:focus-visible` with a 3px outline. In the reduced motion media query, remove all `transition` and `animation` properties. Ensure all icon-only close and previous/next controls receive both `aria-label` and `title`.

- [ ] **Step 4: Run full state, accessibility and responsive QA**

Start `python3 -m http.server 4173 --directory .`; in the in-app browser test 390x844, 768x1024 and 1440x1000 viewports for blank, `full`, `spoon_only`, `hold`, `adapt`, and `pause` states.

Expected: no horizontal overflow or text overlap; all core controls are at least 44px; the first 390px screen shows safety state, food, texture and one action; `hold` appears before every plan detail; pressing Tab shows a focus ring, Enter/Space activates buttons, Escape closes drawers; no console errors.

- [ ] **Step 5: Commit the visual and QA pass**

```bash
git add index.html styles.css app.js tests/feeding-rules.html
git commit -m "feat: polish feeding coach experience"
```

## Spec Coverage Review

| Spec requirement | Implementing task |
| --- | --- |
| 6-7 月龄 MVP、医疗边界、无需远程服务 | Global Constraints, Tasks 1-6 |
| 首次准备度评估与三种结果 | Tasks 1-3 |
| 今日怎么喂、BLW 安全和安排理由 | Task 4 |
| 完整周计划、D1/D2/D3 和复盘日 | Task 4 |
| 餐后记录与稳定/拒绝/风险调整 | Tasks 1 and 5 |
| 指南依据、解释边界和风险优先 | Tasks 1, 3, 4 and 5 |
| 本地迁移和不删除历史数据 | Task 2 |
| 可访问、手机/桌面响应和视觉系统 | Tasks 3, 4 and 6 |

Self-review completed: every specification section is mapped to a task; public function names and return fields match the Shared Interfaces; plan contains no unresolved placeholders. The test strategy intentionally avoids Node because `node --version` is unavailable in this workspace.
