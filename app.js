const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PROFILE_KEY = "baby-profile-v3";
const ASSESSMENT_KEY = "feeding-assessment-v1";
const RECORDS_KEY = "feeding-records-v3";
const PLANS_KEY = "weekly-feeding-plans-v2";
const ADJUSTMENTS_KEY = "feeding-plan-adjustments-v1";
const ACTIVE_WEEK_KEY = "feeding-active-week-v1";

const defaultProfile = {
  babyName: "",
  birthDate: "",
  isPreterm: false,
  gestationWeeks: "",
  gestationDays: "0",
  dueDate: "",
  feedingMode: "mixed",
  allergyStatus: "暂无已知过敏",
  supplementStatus: "按医生建议补充",
  milkType: "混合喂养",
};

const defaultAssessment = {
  readySignals: { sit: false, head: false, interest: false, swallow: false, hand: false },
  risks: { growth: "none", swallow: "none", eczema: "none", medical: "none" },
};

const planTemplates = [
  {
    food: "强化婴儿米粉",
    ingredients: "婴儿米粉 10 克",
    liquid: "已按包装说明准备的液体 50-60 毫升",
    cookingTemp: "不加热；按包装说明冲调",
    serveTemp: "接近体温后上桌",
    consistency: "能挂在勺上，缓慢流动的厚糊",
    steps: "1. 按包装说明准备冲调液体。2. 少量多次加入米粉并搅匀。3. 静置 1 分钟，确认无结块后试温。",
    amount: "1-2 小勺",
    blw: "暂不安排手指食物",
    observe: "皮疹、呕吐、便便和进食疲劳",
    reason: "从单一、富铁的起步食物开始，先建立吞咽和接受度基线。",
  },
  {
    food: "强化婴儿米粉",
    ingredients: "婴儿米粉 10 克",
    liquid: "已按包装说明准备的液体 50-60 毫升",
    cookingTemp: "不加热；按包装说明冲调",
    serveTemp: "接近体温后上桌",
    consistency: "能挂在勺上，缓慢流动的厚糊",
    steps: "1. 按包装说明准备冲调液体。2. 少量多次加入米粉并搅匀。3. 静置 1 分钟，确认无结块后试温。",
    amount: "按接受度维持 1-2 小勺",
    blw: "暂不安排手指食物",
    observe: "接受度、吞咽、坐姿和便便",
    reason: "连续第 2 天复试同一种食物，避免同时改变食材和质地。",
  },
  {
    food: "强化婴儿米粉",
    ingredients: "婴儿米粉 10 克",
    liquid: "已按包装说明准备的液体 50-60 毫升",
    cookingTemp: "不加热；按包装说明冲调",
    serveTemp: "接近体温后上桌",
    consistency: "能挂在勺上，缓慢流动的厚糊",
    steps: "1. 按包装说明准备冲调液体。2. 少量多次加入米粉并搅匀。3. 静置 1 分钟，确认无结块后试温。",
    amount: "按宝宝状态少量",
    blw: "暂不安排手指食物",
    observe: "皮肤、胃肠、疲劳和整体状态",
    reason: "连续第 3 天确认状态稳定，再决定是否新增另一种食物。",
  },
  {
    food: "南瓜泥",
    ingredients: "去皮南瓜 30 克",
    liquid: "温开水 10-15 毫升，按需添加",
    cookingTemp: "蒸汽沸腾后蒸 12-15 分钟",
    serveTemp: "放至接近体温后上桌",
    consistency: "压勺后没有颗粒的细滑泥",
    steps: "1. 去皮去籽切小块。2. 蒸至叉子可轻易压碎。3. 加少量温开水压成细泥并试温。",
    amount: "1-2 小勺",
    blw: "暂不安排手指食物",
    observe: "皮肤、呕吐、便便和吞咽",
    reason: "前一种食物稳定后，只新增一种单一食材，便于观察反应。",
  },
  {
    food: "南瓜泥",
    ingredients: "去皮南瓜 30 克",
    liquid: "温开水 10-15 毫升，按需添加",
    cookingTemp: "蒸汽沸腾后蒸 12-15 分钟",
    serveTemp: "放至接近体温后上桌",
    consistency: "压勺后没有颗粒的细滑泥",
    steps: "1. 去皮去籽切小块。2. 蒸至叉子可轻易压碎。3. 加少量温开水压成细泥并试温。",
    amount: "按接受度维持 1-2 小勺",
    blw: "暂不安排手指食物",
    observe: "接受度、吞咽和胃肠反应",
    reason: "连续第 2 天复试新食物，不和其他新食材混合。",
  },
  {
    food: "南瓜泥",
    ingredients: "去皮南瓜 30 克",
    liquid: "温开水 10-15 毫升，按需添加",
    cookingTemp: "蒸汽沸腾后蒸 12-15 分钟",
    serveTemp: "放至接近体温后上桌",
    consistency: "压勺后没有颗粒的细滑泥",
    steps: "1. 去皮去籽切小块。2. 蒸至叉子可轻易压碎。3. 加少量温开水压成细泥并试温。",
    amount: "按宝宝状态少量",
    blw: "暂不安排手指食物",
    observe: "皮肤、胃肠、疲劳和整体状态",
    reason: "连续第 3 天确认南瓜泥稳定，再进入下一周的新食物块。",
  },
  {
    food: "复盘日",
    ingredients: "本周已稳定且接受度较好的单一食物",
    liquid: "按该食物原有做法准备",
    cookingTemp: "按原食物安全做法加热",
    serveTemp: "接近体温后上桌",
    consistency: "维持宝宝已接受的质地",
    steps: "1. 只复试本周已尝试的食物。2. 沿用宝宝较接受的质地。3. 查看本周记录后决定下周是否新增。",
    amount: "按宝宝状态少量",
    blw: "只用已安全尝试过的形态",
    observe: "整理记录，必要时就诊沟通",
    reason: "不新增食物，复看记录后再决定下一周新增什么和是否调整质地。",
  },
];

const progressionPairs = [
  [
    { food: "牛肉泥", ingredients: "瘦牛肉 20 克，去筋膜", liquid: "熟肉汤或温开水 15-20 毫升", cookingTemp: "沸水煮熟至中心无粉色", serveTemp: "放至接近体温后上桌", consistency: "细腻无纤维硬块的泥", steps: "1. 肉切小块后煮熟。2. 去除筋膜。3. 加少量熟肉汤打细，必要时过筛。", blw: "不提供大块肉条", observe: "便便、吞咽和接受度" },
    { food: "牛油果泥", ingredients: "成熟牛油果 25 克", liquid: "无需额外加水", cookingTemp: "无需烹饪", serveTemp: "室温，确认不冰凉后上桌", consistency: "压后顺滑，无硬块", steps: "1. 去皮去核。2. 压成顺滑泥。3. 确认无硬块后上桌。", blw: "准备度通过后可给两指宽软长条", observe: "皮肤、胃肠和抓握" },
  ],
  [
    { food: "鸡肉泥", ingredients: "鸡腿肉或鸡胸肉 20 克，去皮去筋", liquid: "熟肉汤或温开水 15-20 毫升", cookingTemp: "沸水煮熟至中心无粉色", serveTemp: "放至接近体温后上桌", consistency: "细腻、无纤维硬块的泥", steps: "1. 去皮去筋后煮熟。2. 切碎并加少量熟肉汤打细。3. 试温后上桌。", blw: "不提供大块肉条", observe: "吞咽、接受度和便便" },
    { food: "西兰花泥", ingredients: "西兰花花冠和嫩茎 30 克", liquid: "温开水 10-15 毫升，按需添加", cookingTemp: "蒸汽沸腾后蒸 10-12 分钟", serveTemp: "放至接近体温后上桌", consistency: "细滑，无硬纤维", steps: "1. 洗净后切小朵。2. 蒸至可轻压碎。3. 加少量温开水压成细泥。", blw: "准备度通过后只给蒸软、可压碎的大朵", observe: "胃肠反应和吞咽" },
  ],
  [
    { food: "嫩豆腐泥", ingredients: "嫩豆腐 30 克", liquid: "无需额外加水", cookingTemp: "沸水焯 1-2 分钟", serveTemp: "放至接近体温后上桌", consistency: "压后细滑，无整块滑硬食物", steps: "1. 切大块后焯熟。2. 沥干。3. 压成细泥后上桌。", blw: "暂不提供整块滑硬食物", observe: "皮肤和胃肠反应" },
    { food: "红薯泥", ingredients: "去皮红薯 30 克", liquid: "温开水 10-15 毫升，按需添加", cookingTemp: "蒸汽沸腾后蒸 15 分钟左右", serveTemp: "放至接近体温后上桌", consistency: "压勺后无块状纤维", steps: "1. 去皮切块。2. 蒸至可轻压碎。3. 加少量温开水压细。", blw: "准备度通过后可给非常软的粗长条", observe: "便便变化和接受度" },
  ],
];

const recipes = {
  early: [["米粉肉泥", "富铁起步，质地顺滑"], ["南瓜厚糊", "甜味温和，便于观察接受度"], ["牛油果泥", "能量密度高，适合少量尝试"]],
  middle: [["牛肉末粥", "富铁主食组合"], ["西兰花软朵", "可练习抓握，必须蒸软"], ["鱼泥软饭", "去刺压碎，观察过敏"]],
  late: [["软饭肉末", "接近家庭餐，但保持软烂"], ["鸡蛋饼条", "湿润长条，避免干硬边缘"], ["豆类碎泥", "煮透压碎，不给整颗圆豆"]],
};

const foods = [["强化米粉", "富铁；初期可调成顺滑厚糊。"], ["肉类", "优质铁和蛋白；去筋膜、煮熟、打细。"], ["蛋类", "常见高致敏食物；一次只新增一种。"], ["豆腐", "软、好压碎；注意大豆过敏风险。"], ["西兰花", "蒸软后保留茎部抓握；花冠不能硬。"]];

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

function loadJson(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function parseLocalDate(value) {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function startOfWeek(date = new Date()) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - offset);
  return start;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
}

function formatDate(value, options = { month: "long", day: "numeric" }) {
  const date = typeof value === "string" ? parseLocalDate(value) : value;
  return date ? new Intl.DateTimeFormat("zh-CN", options).format(date) : "--";
}

function formatTimeNow() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function weekday(value) {
  const date = typeof value === "string" ? parseLocalDate(value) : value;
  return date ? `周${["日", "一", "二", "三", "四", "五", "六"][date.getDay()]}` : "--";
}

function ageDaysFrom(value) {
  const date = parseLocalDate(value);
  return date ? Math.floor((new Date() - date) / MS_PER_DAY) : NaN;
}

function monthText(days) {
  if (!Number.isFinite(days)) return "--";
  const safeDays = Math.max(0, days);
  const months = Math.floor(safeDays / 30.4375);
  return `${months}月${Math.max(0, Math.round(safeDays - months * 30.4375))}天`;
}

function getAgeInfo() {
  const actualDays = ageDaysFrom(state.profile.birthDate);
  const correctedDays = state.profile.isPreterm ? ageDaysFrom(state.profile.dueDate) : actualDays;
  const earlyDays = state.profile.isPreterm && state.profile.gestationWeeks
    ? Math.max(0, (40 - Number(state.profile.gestationWeeks)) * 7 - Number(state.profile.gestationDays || 0))
    : 0;
  return { actualDays, correctedDays, earlyDays };
}

function cloneMenuForWeek(menu, weekStart) {
  return menu.map((template, index) => ({ id: newId(), date: dateKey(addDays(weekStart, index)), ...template }));
}

function buildObservationBlock(food, isFirstBlock) {
  return [0, 1, 2].map((index) => ({
    ...food,
    amount: index === 0 ? "1-2 小勺" : index === 1 ? "按接受度维持 1-2 小勺" : "按宝宝状态少量",
    reason: index === 0
      ? `${isFirstBlock ? "上一周记录稳定后，" : "前一种食物稳定后，"}只新增${food.food}这一种食物。`
      : `连续第 ${index + 1} 天复试${food.food}，便于观察接受度和身体反应。`,
  }));
}

function buildProgressionMenu(pair) {
  return [
    ...buildObservationBlock(pair[0], true),
    ...buildObservationBlock(pair[1], false),
    { ...planTemplates[6], reason: "不新增食物，复看这一周的记录后再决定是否进入下一组食物。" },
  ];
}

function recordsForWeek(weekStart) {
  const start = dateKey(weekStart);
  const end = dateKey(addDays(weekStart, 6));
  return state.records.filter((record) => record.date >= start && record.date <= end);
}

function hasStableWeek(weekStart) {
  const records = recordsForWeek(weekStart);
  if (records.length < 2) return false;
  return records.some((record) => record.acceptance === "愿意尝试")
    && !records.some((record) => ["拒绝或哭闹", "暂缓，状态不好"].includes(record.acceptance) || extractConcern(record.notes));
}

function continuePreviousPlan(previousPlan) {
  return previousPlan.map((item) => ({
    ...item,
    reason: "上一周记录不足或仍需观察，先复用已安排食物，不自动新增食物。",
  }));
}

function createPlanForWeek(weekStart) {
  const previousWeekStart = addDays(weekStart, -7);
  const previousPlan = state.plans[dateKey(previousWeekStart)];
  if (!previousPlan) return cloneMenuForWeek(planTemplates, weekStart);
  if (!hasStableWeek(previousWeekStart)) return cloneMenuForWeek(continuePreviousPlan(previousPlan), weekStart);
  const completedStableWeeks = Object.keys(state.plans)
    .filter((key) => key < dateKey(weekStart) && hasStableWeek(parseLocalDate(key))).length;
  const pair = progressionPairs[Math.min(completedStableWeeks - 1, progressionPairs.length - 1)];
  return cloneMenuForWeek(buildProgressionMenu(pair), weekStart);
}

function weekKey() {
  return dateKey(state.weekStart);
}

function getActivePlan() {
  const key = weekKey();
  if (!state.plans[key]) {
    state.plans[key] = createPlanForWeek(state.weekStart);
    savePlans();
  }
  return state.plans[key].sort((left, right) => left.date.localeCompare(right.date));
}

function saveProfile() { localStorage.setItem(PROFILE_KEY, JSON.stringify(state.profile)); }
function saveAssessment() { localStorage.setItem(ASSESSMENT_KEY, JSON.stringify(state.assessment)); }
function saveRecords() { localStorage.setItem(RECORDS_KEY, JSON.stringify(state.records)); }
function savePlans() { localStorage.setItem(PLANS_KEY, JSON.stringify(state.plans)); }
function saveAdjustments() { localStorage.setItem(ADJUSTMENTS_KEY, JSON.stringify(state.adjustments)); }

const savedWeek = parseLocalDate(localStorage.getItem(ACTIVE_WEEK_KEY));
const state = {
  activePage: "home",
  calendarCursor: new Date(),
  weekStart: savedWeek || startOfWeek(),
  profile: { ...defaultProfile, ...loadJson(PROFILE_KEY, loadJson("baby-profile-v2", {})) },
  assessment: { ...defaultAssessment, ...loadJson(ASSESSMENT_KEY, {}) },
  records: loadJson(RECORDS_KEY, loadJson("feeding-records-v2", [])),
  plans: loadJson(PLANS_KEY, {}),
  adjustments: loadJson(ADJUSTMENTS_KEY, []),
};
state.assessment.readySignals = { ...defaultAssessment.readySignals, ...state.assessment.readySignals };
state.assessment.risks = { ...defaultAssessment.risks, ...state.assessment.risks };

function readyCount() {
  return Object.values(state.assessment.readySignals).filter(Boolean).length;
}

function readinessState() {
  const riskValues = Object.values(state.assessment.risks);
  const profileRisk = state.profile.allergyStatus !== "暂无已知过敏";
  const { actualDays, correctedDays } = getAgeInfo();
  const basisDays = state.profile.isPreterm ? correctedDays : actualDays;
  if (profileRisk || riskValues.includes("yes")) return { level: "danger", title: "需医生确认", canBlw: false };
  if (riskValues.includes("unknown")) return { level: "warn", title: "建议先确认", canBlw: false };
  if (!state.profile.birthDate) return { level: "warn", title: "待补充档案", canBlw: false };
  if (readyCount() >= 4 && basisDays >= 120) return { level: "ready", title: "可以尝试", canBlw: true };
  return { level: "warn", title: `准备信号 ${readyCount()}/5`, canBlw: false };
}

function stageKey() {
  const { actualDays, correctedDays } = getAgeInfo();
  const basisDays = state.profile.isPreterm ? correctedDays : actualDays;
  if (basisDays >= 270) return "late";
  if (basisDays >= 180) return "middle";
  return "early";
}

function updatePretermFields(isPreterm = state.profile.isPreterm) {
  $$(".preterm-field, .preterm-only").forEach((node) => node.classList.toggle("is-hidden", !isPreterm));
}

function renderProfileView() {
  const age = getAgeInfo();
  const name = state.profile.babyName || "尚未填写";
  const rows = [
    ["宝宝昵称", name],
    ["出生日期", state.profile.birthDate ? formatDate(state.profile.birthDate, { year: "numeric", month: "long", day: "numeric" }) : "请填写"],
    ["实际月龄", monthText(age.actualDays)],
    ["喂养方式", state.profile.feedingMode === "mixed" ? "勺喂 + BLW 混合" : state.profile.feedingMode === "spoon" ? "先勺喂，少量手指食物观察" : "BLW 为主"],
    ["过敏情况", state.profile.allergyStatus],
    ["补剂喂养", state.profile.supplementStatus],
    ["母乳或配方奶", state.profile.milkType],
  ];
  if (state.profile.isPreterm) {
    const gestation = state.profile.gestationWeeks ? `${state.profile.gestationWeeks} 周 + ${state.profile.gestationDays || 0} 天` : "请填写";
    rows.splice(3, 0, ["矫正月龄", monthText(age.correctedDays)], ["出生孕周", gestation], ["预产期", state.profile.dueDate ? formatDate(state.profile.dueDate, { year: "numeric", month: "long", day: "numeric" }) : "请填写"]);
  }
  $("#profileView").innerHTML = rows.map(([label, value]) => `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
  $("#profileEditButton").textContent = state.profile.birthDate ? "编辑档案" : "填写档案";
}

function renderAssessmentView() {
  const result = readinessState();
  const confirmed = Object.values(state.assessment.risks).filter((value) => value === "yes").length;
  const uncertain = Object.values(state.assessment.risks).filter((value) => value === "unknown").length;
  const riskText = confirmed ? `${confirmed} 项存在` : uncertain ? `${uncertain} 项不确定` : "均确认不存在";
  $("#assessmentView").innerHTML = `
    <div><span>已具备准备信号</span><strong>${readyCount()} / 5</strong></div>
    <div><span>需要医生确认的情况</span><strong>${riskText}</strong></div>
    <div><span>计划建议</span><strong>${escapeHtml(result.title)}</strong></div>
  `;
}

function renderStatus() {
  const age = getAgeInfo();
  const result = readinessState();
  const actual = monthText(age.actualDays);
  const corrected = monthText(age.correctedDays);
  const name = state.profile.babyName || "宝宝";
  $("#topbarSummary").textContent = state.profile.isPreterm ? `${name} · 矫正月龄 ${corrected} · ${result.title}` : `${name} · 月龄 ${actual} · ${result.title}`;
  $("#ageBadge").textContent = state.profile.isPreterm ? `矫正月龄 ${corrected}` : `月龄 ${actual}`;
  $("#readinessBadge").textContent = result.title;
  $("#discoverHint").textContent = state.profile.isPreterm ? "当前按矫正月龄推荐" : "当前按实际月龄推荐";
  const pill = $("#readinessResult");
  pill.textContent = result.title;
  pill.className = `result-pill ${result.level}`;
  $("#decisionText").textContent = result.level === "danger"
    ? "存在需要医生确认的情况时，计划会暂缓 BLW 手指食物。"
    : result.level === "ready"
      ? "准备度已通过，计划会显示保守的 BLW 形态建议。"
      : "准备度不足或仍有不确定项时，计划会保留食物建议，但暂缓手指食物任务。";
  updatePretermFields();
}

function renderWeeklyPlan() {
  const plan = getActivePlan();
  const result = readinessState();
  const end = addDays(state.weekStart, 6);
  $("#weekTitle").textContent = `${formatDate(state.weekStart)} - ${formatDate(end)}`;
  $("#weekSubtitle").textContent = result.canBlw ? "准备度通过，显示保守 BLW 形态" : "准备度未通过或需医生确认，暂缓 BLW 手指食物";
  $("#weeklyPlanBoard").innerHTML = plan.map((item, index) => {
    const blw = result.canBlw ? item.blw : "暂缓手指食物；先关注坐姿、头颈控制与吞咽";
    const reason = item.reason || "按宝宝档案、准备度和前一餐记录决定是否保持或调整这一餐。";
    return `
      <article class="plan-row ${index % 2 ? "is-alt" : ""}">
        <time class="plan-date" datetime="${escapeHtml(item.date)}"><strong>${weekday(item.date)}</strong><span>${formatDate(item.date)}</span></time>
        <div class="plan-content">
          <div class="plan-summary">
            <div><span>食物类型</span><strong>${escapeHtml(item.food)}</strong></div>
            <div><span>喂养量</span><strong>${escapeHtml(item.amount)}</strong></div>
            <div><span>BLW 形态</span><strong>${escapeHtml(blw)}</strong></div>
            <div><span>观察重点</span><strong>${escapeHtml(item.observe)}</strong></div>
          </div>
          <div class="plan-reason"><span>这样安排的原因</span><p>${escapeHtml(reason)}</p></div>
          <details class="plan-details">
            <summary>查看制作详情</summary>
            <div class="recipe-detail-grid">
              <div><span>食材及用量</span><strong>${escapeHtml(item.ingredients)}</strong></div>
              <div><span>液体或水量</span><strong>${escapeHtml(item.liquid)}</strong></div>
              <div><span>烹饪温度</span><strong>${escapeHtml(item.cookingTemp)}</strong></div>
              <div><span>上桌温度</span><strong>${escapeHtml(item.serveTemp)}</strong></div>
              <div><span>浓稠度</span><strong>${escapeHtml(item.consistency)}</strong></div>
              <div class="recipe-steps"><span>制作步骤</span><strong>${escapeHtml(item.steps)}</strong></div>
            </div>
          </details>
        </div>
        <div class="plan-actions">
          <button class="button-outline" type="button" data-edit-plan-id="${item.id}">编辑</button>
          <button class="button-dark" type="button" data-record-plan-id="${item.id}">记录这餐</button>
        </div>
      </article>`;
  }).join("");
}

function renderPlanRationale() {
  const blocks = [];
  getActivePlan().forEach((item) => {
    const food = item.food.replace(/（.*?）/g, "").trim();
    const last = blocks[blocks.length - 1];
    if (last && last.food === food) last.items.push(item);
    else blocks.push({ food, items: [item] });
  });
  const newFoodBlocks = blocks.filter((block) => block.food !== "复盘日");
  const blockText = blocks.map((block) => {
    const first = block.items[0].date;
    const last = block.items[block.items.length - 1].date;
    if (block.food === "复盘日") return `${formatDate(first)}为复盘日，不新增食物`;
    return `${formatDate(first)}-${formatDate(last)}连续尝试${block.food} ${block.items.length} 天`;
  }).join("；");
  const usesObservationBlocks = newFoodBlocks.every((block) => block.items.length >= 2);
  const earlyNote = state.profile.isPreterm
    ? "早产儿模式会同时参考矫正月龄和准备度；若有特殊医嘱或风险项，不自动引入新食物。"
    : "新食物按连续观察块安排，已接受食物可复用，但不与新食物混在同一餐。";
  const title = usesObservationBlocks ? "本周按连续观察块安排新食物。" : "本周计划已被自定义，请逐日查看安排原因。";
  const summary = usesObservationBlocks
    ? `${blockText}。每个新食物连续安排 2-3 天，减少同时变化的变量，便于结合接受度和观察记录决定下一步。${earlyNote}`
    : `${blockText}。自定义计划仍建议一次只新增一种食物，并保留足够观察时间。${earlyNote}`;
  $("#planRationale").innerHTML = `<div><p class="kicker">本周安排依据</p><strong>${escapeHtml(title)}</strong><p>${escapeHtml(summary)}</p></div>`;
}

function adjustmentMessage(adjustment) {
  return adjustment.type === "pause"
    ? `记录中出现“${escapeHtml(adjustment.trigger)}”。建议暂缓新增食物和 BLW 手指食物，并按症状咨询医生。`
    : `“${escapeHtml(adjustment.food)}”的接受度较低。建议下一次少量复试，不强迫进食。`;
}

function renderAdjustments() {
  const pending = state.adjustments.filter((item) => item.status === "pending");
  const container = $("#planAdjustments");
  container.classList.toggle("is-hidden", pending.length === 0);
  container.innerHTML = pending.map((item) => `
    <section class="adjustment-item ${item.type}">
      <div><p class="kicker">待确认的计划调整</p><strong>${item.type === "pause" ? "建议暂停新增食物" : "建议调整下一次尝试"}</strong><p>${adjustmentMessage(item)}</p></div>
      <div class="adjustment-actions"><button class="button-outline" type="button" data-dismiss-adjustment="${item.id}">保留原计划</button><button class="button-dark" type="button" data-apply-adjustment="${item.id}">应用调整</button></div>
    </section>`).join("");
}

function renderCalendar() {
  const cursor = state.calendarCursor;
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  $("#calendarTitle").textContent = `${year}年${month + 1}月`;
  const first = new Date(year, month, 1);
  const start = addDays(first, -((first.getDay() + 6) % 7));
  const today = dateKey(new Date());
  const cells = [];
  for (let index = 0; index < 42; index += 1) {
    const date = addDays(start, index);
    const key = dateKey(date);
    const records = state.records.filter((record) => record.date === key).sort((left, right) => (left.time || "").localeCompare(right.time || ""));
    cells.push(`<div class="calendar-day ${date.getMonth() !== month ? "outside" : ""} ${key === today ? "today" : ""}"><span class="calendar-date">${date.getDate()}</span>${records.map((record) => `<button class="meal-chip" type="button" data-record-id="${record.id}" aria-label="${escapeHtml(record.date)} ${escapeHtml(record.time || "")}，${escapeHtml(record.foodType)}，${escapeHtml(record.amount)}">${escapeHtml(record.foodType)} · ${escapeHtml(record.amount)}</button>`).join("")}</div>`);
  }
  $("#recordCalendar").innerHTML = cells.join("");
}

function renderDiscover() {
  $("#recipeList").innerHTML = recipes[stageKey()].map(([name, description]) => `<div class="info-row"><strong>${name}</strong><span>${description}</span></div>`).join("");
  $("#foodList").innerHTML = foods.map(([name, description]) => `<div class="info-row"><strong>${name}</strong><span>${description}</span></div>`).join("");
}

function renderAll() {
  renderProfileView();
  renderAssessmentView();
  renderStatus();
  renderPlanRationale();
  renderWeeklyPlan();
  renderAdjustments();
  renderCalendar();
  renderDiscover();
}

function syncProfileForm() {
  Object.entries(state.profile).forEach(([key, value]) => {
    const input = $(`#${key}`);
    if (!input) return;
    input.type === "checkbox" ? input.checked = Boolean(value) : input.value = value;
  });
  updatePretermFields(state.profile.isPreterm);
}

function readProfileForm() {
  state.profile = {
    babyName: $("#babyName").value.trim(),
    birthDate: $("#birthDate").value,
    isPreterm: $("#isPreterm").checked,
    gestationWeeks: $("#gestationWeeks").value,
    gestationDays: $("#gestationDays").value,
    dueDate: $("#dueDate").value,
    feedingMode: $("#feedingMode").value,
    allergyStatus: $("#allergyStatus").value,
    supplementStatus: $("#supplementStatus").value,
    milkType: $("#milkType").value,
  };
}

function syncAssessmentForm() {
  $$(".ready-check").forEach((input) => input.checked = Boolean(state.assessment.readySignals[input.value]));
  Object.entries(state.assessment.risks).forEach(([key, value]) => {
    const input = document.querySelector(`input[name="risk-${key}"][value="${value}"]`);
    if (input) input.checked = true;
  });
}

function readAssessmentForm() {
  const readySignals = {};
  $$(".ready-check").forEach((input) => { readySignals[input.value] = input.checked; });
  const risks = {};
  ["growth", "swallow", "eczema", "medical"].forEach((key) => { risks[key] = document.querySelector(`input[name="risk-${key}"]:checked`).value; });
  state.assessment = { readySignals, risks };
}

function setProfileEditing(editing) {
  $("#profileView").classList.toggle("is-hidden", editing);
  $("#profileForm").classList.toggle("is-hidden", !editing);
  $("#profileEditButton").classList.toggle("is-hidden", editing);
  if (editing) syncProfileForm();
}

function setAssessmentEditing(editing) {
  $("#assessmentView").classList.toggle("is-hidden", editing);
  $("#assessmentForm").classList.toggle("is-hidden", !editing);
  $("#assessmentEditButton").classList.toggle("is-hidden", editing);
  if (editing) syncAssessmentForm();
}

function setRecordDefaults(form = $("#quickRecordForm")) {
  form.elements.recordDate.value = dateKey(new Date());
  form.elements.recordTime.value = formatTimeNow();
}

function showPage(page) {
  state.activePage = page;
  $$('[data-page-panel]').forEach((panel) => panel.classList.toggle("is-active", panel.dataset.pagePanel === page));
  $$('[data-page]').forEach((button) => button.classList.toggle("is-active", button.dataset.page === page));
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => toast.classList.remove("is-visible"), 2800);
}

function openPlanDialog(item) {
  const isNew = !item;
  const value = item || {
    id: "", date: dateKey(state.weekStart), food: "", ingredients: "", liquid: "", cookingTemp: "", serveTemp: "", consistency: "", reason: "", steps: "", amount: "", blw: "", observe: "",
  };
  $("#planDialogTitle").textContent = isNew ? "添加一餐" : "编辑一餐";
  Object.entries(value).forEach(([key, content]) => {
    const input = $(`#plan${key.charAt(0).toUpperCase()}${key.slice(1)}`);
    if (input) input.value = content;
  });
  $("#planDate").min = dateKey(state.weekStart);
  $("#planDate").max = dateKey(addDays(state.weekStart, 6));
  $("#planDialog").showModal();
}

function savePlanFromDialog(event) {
  event.preventDefault();
  if (!event.currentTarget.checkValidity()) {
    event.currentTarget.reportValidity();
    return;
  }
  const plan = getActivePlan();
  const item = {
    id: $("#planItemId").value || newId(),
    date: $("#planDate").value,
    food: $("#planFood").value.trim(),
    ingredients: $("#planIngredients").value.trim(),
    liquid: $("#planLiquid").value.trim(),
    cookingTemp: $("#planCookingTemp").value.trim(),
    serveTemp: $("#planServeTemp").value.trim(),
    consistency: $("#planConsistency").value.trim(),
    reason: $("#planReason").value.trim(),
    steps: $("#planSteps").value.trim(),
    amount: $("#planAmount").value.trim(),
    blw: $("#planBlw").value.trim(),
    observe: $("#planObserve").value.trim(),
  };
  const index = plan.findIndex((entry) => entry.id === item.id);
  if (index >= 0) plan[index] = item;
  else plan.push(item);
  state.plans[weekKey()] = plan;
  savePlans();
  $("#planDialog").close();
  renderAll();
  showToast(index >= 0 ? "计划已保存" : "已添加一餐");
}

function restoreWeekPlan() {
  state.plans[weekKey()] = createPlanForWeek(state.weekStart);
  savePlans();
  renderAll();
  showToast("已恢复推荐计划");
}

function seedRecordFromPlan(planId) {
  const item = getActivePlan().find((entry) => entry.id === planId);
  if (!item) return;
  $("#recordDate").value = item.date;
  $("#recordFoodType").value = item.food;
  $("#recordAmount").value = item.amount;
  $("#recordTime").focus();
}

function extractConcern(notes) {
  const match = String(notes || "").match(/皮疹|荨麻疹|呕吐|腹泻|反复呛咳|呛咳|呼吸|喘|血便|浮肿/);
  return match ? match[0] : "";
}

function createAdjustment(record) {
  const concern = extractConcern(record.notes);
  const lowAcceptance = ["只尝了一点", "拒绝或哭闹", "暂缓，状态不好"].includes(record.acceptance);
  if (!concern && !lowAcceptance) return null;
  const target = getActivePlan().find((item) => item.date >= record.date && item.food.replace(/（.*）/g, "") === record.foodType.replace(/（.*）/g, "")) || getActivePlan().find((item) => item.date >= record.date);
  return {
    id: newId(), recordId: record.id, targetPlanId: target?.id || "", date: record.date, food: record.foodType,
    trigger: concern || record.acceptance, type: concern || record.acceptance === "暂缓，状态不好" ? "pause" : "retry", status: "pending",
  };
}

function addRecordFromForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.checkValidity()) { form.reportValidity(); return; }
  const record = {
    id: newId(), date: form.elements.recordDate.value, time: form.elements.recordTime.value, foodType: form.elements.recordFoodType.value.trim(), amount: form.elements.recordAmount.value.trim(), acceptance: form.elements.recordAcceptance.value, notes: form.elements.recordNotes.value.trim(),
  };
  state.records.unshift(record);
  state.records = state.records.slice(0, 200);
  const adjustment = createAdjustment(record);
  if (adjustment) state.adjustments.unshift(adjustment);
  saveRecords();
  saveAdjustments();
  form.reset();
  setRecordDefaults(form);
  if (form.id === "calendarRecordForm") $("#recordDialog").close();
  state.calendarCursor = parseLocalDate(record.date) || new Date();
  renderAll();
  showToast(adjustment ? "已保存记录，请确认计划调整建议" : "喂养记录已保存");
}

function openRecordDialog() {
  const form = $("#calendarRecordForm");
  form.reset();
  setRecordDefaults(form);
  $("#recordDialog").showModal();
}

function applyAdjustment(id) {
  const adjustment = state.adjustments.find((item) => item.id === id);
  const plan = getActivePlan();
  const target = plan.find((item) => item.id === adjustment?.targetPlanId);
  if (!adjustment || !target) { showToast("这项建议已不在当前周计划中"); return; }
  if (adjustment.type === "pause") {
    Object.assign(target, {
      food: "暂停新增食物", ingredients: "仅复用已安全接受的食物", liquid: "按已接受食物的原有做法准备", cookingTemp: "按原食物安全做法加热", serveTemp: "接近体温后上桌", consistency: "维持已接受的质地", steps: "1. 当天不新增食物。2. 不安排 BLW 手指食物。3. 根据观察到的情况咨询医生后再调整。", amount: "按宝宝状态少量", blw: "暂缓 BLW 手指食物", observe: `重点关注${adjustment.trigger}及整体状态`,
    });
  } else {
    target.food = `${adjustment.food}（少量复试）`;
    target.amount = "比上次更少，不强迫进食";
    target.blw = "维持已安全尝试过的形态";
    target.observe = "复试接受度；若再次拒绝，保留记录后再决定";
  }
  adjustment.status = "applied";
  state.plans[weekKey()] = plan;
  savePlans();
  saveAdjustments();
  renderAll();
  showToast("已应用到本周计划");
}

function dismissAdjustment(id) {
  const adjustment = state.adjustments.find((item) => item.id === id);
  if (!adjustment) return;
  adjustment.status = "dismissed";
  saveAdjustments();
  renderAdjustments();
  showToast("已保留原计划");
}

function showMealDetail(id) {
  const record = state.records.find((item) => item.id === id);
  if (!record) return;
  $("#mealDialogTitle").textContent = `${record.foodType} · ${record.amount}`;
  $("#mealDialogBody").innerHTML = `<div><span>日期和时间</span><strong>${escapeHtml(record.date)} ${escapeHtml(record.time || "未填写时间")}</strong></div><div><span>接受度</span><strong>${escapeHtml(record.acceptance)}</strong></div><div><span>观察记录</span><p>${escapeHtml(record.notes || "暂无补充观察。")}</p></div>`;
  $("#mealDialog").showModal();
}

function bindEvents() {
  $$('[data-page]').forEach((button) => button.addEventListener("click", () => showPage(button.dataset.page)));
  $("#profileEditButton").addEventListener("click", () => setProfileEditing(true));
  $("#profileCancelButton").addEventListener("click", () => setProfileEditing(false));
  $("#isPreterm").addEventListener("change", (event) => updatePretermFields(event.target.checked));
  $("#profileForm").addEventListener("submit", (event) => { event.preventDefault(); if (!event.currentTarget.checkValidity()) { event.currentTarget.reportValidity(); return; } readProfileForm(); saveProfile(); setProfileEditing(false); renderAll(); showToast("宝宝档案已保存"); });
  $("#assessmentEditButton").addEventListener("click", () => setAssessmentEditing(true));
  $("#assessmentCancelButton").addEventListener("click", () => setAssessmentEditing(false));
  $("#assessmentForm").addEventListener("submit", (event) => { event.preventDefault(); readAssessmentForm(); saveAssessment(); setAssessmentEditing(false); renderAll(); showToast("辅食准备评估已保存"); });
  $("#prevWeek").addEventListener("click", () => { state.weekStart = addDays(state.weekStart, -7); localStorage.setItem(ACTIVE_WEEK_KEY, weekKey()); renderAll(); });
  $("#nextWeek").addEventListener("click", () => { state.weekStart = addDays(state.weekStart, 7); localStorage.setItem(ACTIVE_WEEK_KEY, weekKey()); renderAll(); });
  $("#restoreWeekPlan").addEventListener("click", restoreWeekPlan);
  $("#addPlanMeal").addEventListener("click", () => openPlanDialog());
  $("#planEditForm").addEventListener("submit", savePlanFromDialog);
  ["#closePlanDialog", "#cancelPlanEdit"].forEach((selector) => $(selector).addEventListener("click", () => $("#planDialog").close()));
  $("#weeklyPlanBoard").addEventListener("click", (event) => {
    const edit = event.target.closest("[data-edit-plan-id]");
    const record = event.target.closest("[data-record-plan-id]");
    if (edit) openPlanDialog(getActivePlan().find((item) => item.id === edit.dataset.editPlanId));
    if (record) seedRecordFromPlan(record.dataset.recordPlanId);
  });
  $("#planAdjustments").addEventListener("click", (event) => {
    const apply = event.target.closest("[data-apply-adjustment]");
    const dismiss = event.target.closest("[data-dismiss-adjustment]");
    if (apply) applyAdjustment(apply.dataset.applyAdjustment);
    if (dismiss) dismissAdjustment(dismiss.dataset.dismissAdjustment);
  });
  $("#quickRecordForm").addEventListener("submit", addRecordFromForm);
  $("#calendarRecordForm").addEventListener("submit", addRecordFromForm);
  $("#recordFromCalendar").addEventListener("click", openRecordDialog);
  ["#closeRecordDialog", "#cancelRecordDialog"].forEach((selector) => $(selector).addEventListener("click", () => $("#recordDialog").close()));
  $("#prevMonth").addEventListener("click", () => { state.calendarCursor = new Date(state.calendarCursor.getFullYear(), state.calendarCursor.getMonth() - 1, 1); renderCalendar(); });
  $("#nextMonth").addEventListener("click", () => { state.calendarCursor = new Date(state.calendarCursor.getFullYear(), state.calendarCursor.getMonth() + 1, 1); renderCalendar(); });
  $("#recordCalendar").addEventListener("click", (event) => { const button = event.target.closest("[data-record-id]"); if (button) showMealDetail(button.dataset.recordId); });
}

syncProfileForm();
syncAssessmentForm();
setRecordDefaults();
bindEvents();
renderAll();
