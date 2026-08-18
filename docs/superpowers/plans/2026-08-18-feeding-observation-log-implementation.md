# 辅食观察记录器 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将现有的本地辅食计划原型完全重构为可离线记录、登录后自动跨设备同步的“辅食观察记录器”。

**Architecture:** 浏览器以 IndexedDB 保存餐食快照与待同步操作，页面始终从本地数据渲染。Supabase Auth 提供邮箱无密码登录，Postgres 以账户级 RLS 隔离数据；客户端通过版本化 RPC 上传整餐快照并在并发编辑时创建可选择的冲突副本。应用保持无打包静态站点，使用 ES modules、原生 Web Components/DOM 和 Supabase 的固定版本 ESM CDN。

**Tech Stack:** 原生 HTML、CSS、ES modules、IndexedDB、Supabase Auth/Postgres/RLS/RPC、`@playwright/test`、Node 内置测试运行器、`fake-indexeddb`、Python 静态服务器。

**Workspace Commands:** 将 `NODE_BIN` 设为 `/Users/lyy/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node`，将 `PNPM_BIN` 设为 `/Users/lyy/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/pnpm`。本机默认 PATH 没有可靠的 `node`；所有下方 Node 和包管理命令均使用这两个变量。

## Global Constraints

- 本产品不包含辅食计划、食谱、准备度评估、自动调整、医学判断或旧版数据迁移。
- 记录一餐可包含多种食材；食材条目分别保存进食量、形态、进食方式、五档喜好、进食顺利和可选观察。
- 每餐可关联一条瓶喂奶记录，奶量单位固定为 ml，喂奶时间与辅食时间独立；空值不是 0 ml。
- 新食材默认建议为“新食材 + 单独观察”，但用户可修改；“需观察”和“已稳定”只能由用户设置，系统不作诊断或自动定论。
- 本地保存必须立即成功；未登录、离线、同步失败或会话失效不得阻止记录。
- 云端数据必须按账户 RLS 隔离；服务角色密钥绝不进入浏览器或仓库；前端只使用 Supabase publishable/anon key。
- 同一餐在两台设备发生并发编辑时，不静默采用最后写入；必须保留本地冲突副本，让用户选择保留版本。
- 账号切换前如有待同步操作，必须要求用户同步，或明确导出/清除本机待同步数据。
- UI 按 `Cozy-Stickerbook-UI.md`：`#121212` 负责结构、主操作和焦点；彩色只表达语义；面板使用粗黑描边与硬阴影；不使用渐变球、玻璃拟态或营销 hero。
- 视觉 token 固定为：`--ink: #121212`、`--paper: #fffdf8`、`--surface: #ffffff`、`--muted: #68645d`、`--line: rgba(18,18,18,.16)`、`--actual: #d6f4fb`、`--corrected: #ffd9ee`、`--holiday: #d9c2ff`、`--sunny: #fff0a5`、`--mint: #dff7df`。
- “贴纸餐次条”是全站唯一的高辨识度元素：每条餐食和食材状态都以带 2px 黑边、短硬阴影、彩色语义底的紧凑贴纸呈现；除此之外保持克制和工具优先。
- 中文标题使用系统圆润黑体回退栈，正文使用系统 sans-serif，数字使用 `font-variant-numeric: tabular-nums`；不使用负字距或按视口缩放字号。
- 手机触控目标至少 44 x 44 px，颜色不单独表达状态，所有抽屉/弹层支持 Escape、焦点管理和 `prefers-reduced-motion`。

## External Prerequisites

1. 创建 Supabase 项目，启用 Email OTP 或 Magic Link，并配置生产与本地地址的 redirect URL。
2. 在执行 Task 3 前，通过 Supabase CLI 将项目链接到目标项目；项目 ref 和数据库密码只在终端安全配置中使用，不写入仓库。
3. `runtime-config.js` 以空安全默认值受版本控制；部署目标在发布时填入 `SUPABASE_URL` 和浏览器可公开的 `SUPABASE_ANON_KEY`。不填写 service role key。

---

## File Structure

| 文件 | 责任 |
| --- | --- |
| `index.html` | 精简页面骨架、三个主页面、底部抽屉、日期详情、登录与冲突对话框、可访问语义。 |
| `styles.css` | Cozy Stickerbook token、响应式布局、贴纸组件、日历、抽屉、动画与可访问状态。 |
| `app.js` | 页面状态、路由、事件委托、渲染协调和 UI 与仓储接口的连接。 |
| `js/domain.js` | 纯数据模型、输入校验、餐食名称、食材汇总、日历分组和冲突副本生成。 |
| `js/local-db.js` | IndexedDB schema、业务实体读写、原子餐食保存、待同步队列和本地设置。 |
| `js/sync-queue.js` | 纯同步队列合并、账户切换判定、远端版本合并与冲突检测。 |
| `js/supabase-sync.js` | Auth、RPC 调用、账户范围全量对账、推送队列、同步状态与重试。 |
| `runtime-config.js` | 已跟踪的安全空配置；值为空时应用保持仅本机记录模式，发布时由部署目标注入公开 Supabase 配置。 |
| `supabase/migrations/20260818_feeding_observation.sql` | 表、约束、索引、RLS policy 和版本化同步 RPC。 |
| `tests/unit/domain.test.mjs` | 纯领域规则及展示分组单元测试。 |
| `tests/unit/sync-queue.test.mjs` | 队列合并、版本冲突和账户切换单元测试。 |
| `tests/browser/observation-log.spec.mjs` | 首次记录、编辑、月历、食材库、离线与同步提示浏览器回归。 |
| `playwright.config.mjs` | 静态服务器及桌面/手机浏览器项目配置。 |
| `package.json` | 测试命令和只用于开发验证的依赖。 |

## Shared Interfaces

```js
// js/domain.js
export const FOOD_FORMS = ["糊状", "泥状", "碎末/颗粒", "条状/块状手指食物", "饼状", "其他"];
export const FEEDING_METHODS = ["成人勺喂", "宝宝自己勺吃", "手抓吃", "其他"];
export const PREFERENCE_LEVELS = ["很喜欢", "喜欢", "一般", "犹豫", "拒绝"];

export function createMealDraft(now, recentByFood);
export function normalizeFoodName(value);
export function defaultMealTitle(entries);
export function validateMealDraft(draft);
export function summarizeFood(food, entries);
export function groupMealsForCalendar(meals, monthCursor);
export function createConflictCopy(localMeal, remoteMeal);

// js/local-db.js
export async function openObservationDb();
export async function saveMealBundle(db, bundle, { enqueue = true } = {});
export async function listMealsByDateRange(db, startDate, endDate);
export async function listFoodSummaries(db);
export async function setFoodFlags(db, foodId, flags);
export async function listPendingOperations(db, accountId);
export async function replacePendingOperations(db, accountId, operations);
export async function hasPendingOperationsForOtherAccount(db, accountId);

// js/sync-queue.js
export function enqueueOperation(queue, operation);
export function mergeRemoteMeal(localMeal, remoteMeal);
export function canSwitchAccount({ activeAccountId, nextAccountId, pendingOperations });

// js/supabase-sync.js
export function createSyncService({ db, onStateChange, onDataChange });
// Service exposes: signInWithEmail(email), signOut(), syncNow(), getSession(), resolveMealConflict(id, choice), deleteCloudData()
```

`mealBundle` has `{ meal, entries, milkFeed }`. `meal` has `id`, `accountId`, `date`, `mealTime`, `title`, `notes`, `version`, `updatedAt`, `deletedAt`; each entry has a stable `id`, `accountId`, `mealId`, `foodId`, `amount`, `form`, `method`, `preference`, `isSmooth`, `observeIndividually`, `notes`; `milkFeed` has a stable `id`, `accountId`, `mealId`, `feedTime`, `offeredMl`, `consumedMl`. Child `accountId` values must equal their parent meal's `accountId`. IDs use `crypto.randomUUID()` and are created on the client so offline records have stable identities before syncing.

### Task 1: Establish Test Tooling and the New Domain Contract

**Files:**
- Create: `package.json`
- Create: `playwright.config.mjs`
- Create: `tests/unit/domain.test.mjs`
- Create: `tests/unit/sync-queue.test.mjs`
- Create: `tests/browser/observation-log.spec.mjs`
- Create: `js/domain.js`
- Create: `js/sync-queue.js`

**Interfaces:**
- Consumes: no existing application code.
- Produces: all pure functions in the Shared Interfaces section and repeatable unit/browser test commands.

- [ ] **Step 1: Write failing domain and queue tests before app code**

Create `tests/unit/domain.test.mjs` with these cases:

```js
import test from "node:test";
import assert from "node:assert/strict";
import {
  createMealDraft, defaultMealTitle, normalizeFoodName,
  validateMealDraft, groupMealsForCalendar, createConflictCopy
} from "../../js/domain.js";

test("first food gets default new-food observation flags", () => {
  const draft = createMealDraft(new Date("2026-08-18T09:10:00"), new Map());
  assert.equal(draft.entries[0].isNewSuggestion, true);
  assert.equal(draft.entries[0].observeIndividually, true);
});
test("default title follows the entered food order", () => {
  assert.equal(defaultMealTitle([{ foodName: "南瓜" }, { foodName: "西兰花" }]), "南瓜 + 西兰花");
});
test("normalization merges whitespace variants", () => {
  assert.equal(normalizeFoodName("  西 兰 花 "), "西兰花");
});
test("meal validation rejects missing food amount and impossible milk quantity", () => {
  const result = validateMealDraft({ entries: [{ foodName: "南瓜", amount: "" }], milkFeed: { offeredMl: 90, consumedMl: 120 } });
  assert.deepEqual(result.fieldErrors, { "entries.0.amount": "请填写进食量", "milkFeed.consumedMl": "摄入量不能大于提供量" });
});
test("calendar keeps two meals separately and counts the remainder", () => {
  const day = groupMealsForCalendar([{ id: "a", date: "2026-08-18", mealTime: "09:00" }, { id: "b", date: "2026-08-18", mealTime: "12:00" }, { id: "c", date: "2026-08-18", mealTime: "18:00" }], "2026-08").get("2026-08-18");
  assert.equal(day.visible.length, 2);
  assert.equal(day.remainingCount, 1);
});
test("concurrent meal edit creates a clearly linked conflict copy", () => {
  const conflict = createConflictCopy({ id: "meal-1", title: "南瓜", version: 2 }, { id: "meal-1", title: "南瓜 + 米糊", version: 3 });
  assert.equal(conflict.sourceMealId, "meal-1");
  assert.match(conflict.title, /冲突副本/);
});
```

Create `tests/unit/sync-queue.test.mjs` with tests that assert: an edit replaces an unsent create for the same meal; delete supersedes the pending create; a remote record with the same version is ignored; a different remote version returns `{ kind: "conflict" }`; and `canSwitchAccount` returns `{ allowed: false, reason: "pending_operations" }` when pending operations belong to the active account.

- [ ] **Step 2: Verify the new tests fail**

Run: `$NODE_BIN --test tests/unit/domain.test.mjs tests/unit/sync-queue.test.mjs`

Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `js/domain.js` and `js/sync-queue.js`.

- [ ] **Step 3: Implement only the pure data contract**

Create `js/domain.js` and `js/sync-queue.js` as ES modules. Keep them free of DOM, IndexedDB, network calls, timestamps other than injected values, and global mutable state. Ensure validation returns this shape:

```js
{ valid: false, fieldErrors: { "entries.0.amount": "请填写进食量" } }
```

Use `Intl.Collator("zh-CN")` for stable food ordering only where a list needs a sort; never reorder the foods entered within a meal. In `enqueueOperation`, reduce operations by `{ accountId, entityType, entityId }`: `create + update` remains one `create` with the newest payload, and `create + delete` removes both operations.

- [ ] **Step 4: Add test scripts and make the unit suite pass**

Create `package.json`:

```json
{
  "private": true,
  "type": "module",
  "scripts": {
    "test:unit": "/Users/lyy/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --test tests/unit/*.test.mjs",
    "test:browser": "playwright test",
    "test": "pnpm test:unit && pnpm test:browser"
  },
  "devDependencies": {
    "@playwright/test": "1.55.0",
    "fake-indexeddb": "6.0.0"
  }
}
```

Create `playwright.config.mjs`:

```js
import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/browser",
  use: { baseURL: "http://127.0.0.1:4173", trace: "retain-on-failure" },
  webServer: { command: "python3 -m http.server 4173 --directory .", url: "http://127.0.0.1:4173", reuseExistingServer: true },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } } },
    { name: "mobile", use: { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } } }
  ]
});
```

Install dependencies with `$PNPM_BIN install`, then run `$PNPM_BIN test:unit`.

Expected: all domain and queue cases PASS.

- [ ] **Step 5: Commit the tested domain boundary**

```bash
git add package.json playwright.config.mjs js/domain.js js/sync-queue.js tests/unit
git commit -m "test: add observation log domain contract"
```

### Task 2: Add Offline-First IndexedDB Storage

**Files:**
- Create: `js/local-db.js`
- Create: `tests/unit/local-db.test.mjs`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: `mealBundle` and operation objects from Task 1.
- Produces: all `js/local-db.js` functions in Shared Interfaces; object stores named `meals`, `foodEntries`, `milkFeeds`, `foods`, `settings`, `syncOperations`, and `conflicts`.

- [ ] **Step 1: Write a failing IndexedDB transaction test**

Create `tests/unit/local-db.test.mjs` and install a fresh fake IndexedDB before each test:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { openObservationDb, saveMealBundle, listMealsByDateRange, listPendingOperations } from "../../js/local-db.js";

test("saving one meal bundle persists entries, milk and one queued operation atomically", async () => {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  const db = await openObservationDb();
  await saveMealBundle(db, {
    meal: { id: "meal-1", accountId: "local", date: "2026-08-18", mealTime: "09:10", title: "南瓜", version: 1 },
    entries: [{ id: "entry-1", accountId: "local", mealId: "meal-1", foodId: "food-1", foodName: "南瓜", amount: "2 小勺" }],
    milkFeed: { id: "milk-1", accountId: "local", mealId: "meal-1", feedTime: "10:00", offeredMl: 150, consumedMl: 120 }
  });
  assert.equal((await listMealsByDateRange(db, "2026-08-18", "2026-08-18")).length, 1);
  assert.equal((await listPendingOperations(db, "local")).length, 1);
});
```

Add a second test that writes a create then an update for `meal-1` and asserts the queue still contains one newest create operation.

- [ ] **Step 2: Verify the storage tests fail**

Run: `$NODE_BIN --test tests/unit/local-db.test.mjs`

Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `js/local-db.js`.

- [ ] **Step 3: Implement IndexedDB stores and atomic meal writes**

Create `js/local-db.js` with database name `feeding-observation-v1`, version `1`, and these indexes:

```js
// meals: id; indexes ["accountId", "date", "updatedAt", ["accountId", "date"]]
// foodEntries: id; indexes ["mealId", "foodId", ["accountId", "foodId"]]
// milkFeeds: id; index ["mealId"]
// foods: id; unique index ["accountId", "normalizedName"]
// syncOperations: id; index ["accountId", "createdAt"]
// conflicts: id; index ["accountId", "createdAt"]
```

`saveMealBundle` must write the meal, all entries, the optional milk feed, newly discovered foods, and one coalesced `meal` sync operation in a single read-write transaction. Use `navigator.onLine` only for UI messaging, never to decide whether a local save is allowed. Store unauthenticated operations under account ID `"local"`; on first login, reassign them to the authenticated ID before sync.

- [ ] **Step 4: Make local persistence tests pass**

Implement `listMealsByDateRange`, `listFoodSummaries`, `setFoodFlags`, queue queries, and an exported `clearObservationDbForTest` used only from unit tests. Rerun `$PNPM_BIN test:unit`.

Expected: the bundle is queryable after closing and reopening the fake database; update coalesces with its pending create; all Task 1–2 tests PASS. Actual page reload and offline-save interaction tests are added in Task 6 after the new record UI exists.

- [ ] **Step 5: Ignore credentials, not user data schema**

Add exactly these ignores:

```gitignore
node_modules/
test-results/
playwright-report/
.superpowers/
```

Do not ignore `supabase/`, `tests/`, `js/`, or migration files.

- [ ] **Step 6: Commit offline storage**

```bash
git add js/local-db.js .gitignore tests/unit/local-db.test.mjs
git commit -m "feat: add offline observation storage"
```

### Task 3: Provision Supabase Schema, RLS, and Versioned Sync RPC

**Files:**
- Create: `supabase/migrations/20260818_feeding_observation.sql`
- Create: `runtime-config.js`
- Modify: `tests/unit/sync-queue.test.mjs`
- Create: `docs/supabase-setup.md`

**Interfaces:**
- Consumes: client-generated UUIDs, `mealBundle` fields, and `expectedVersion` from queued operations.
- Produces: `public.foods`, `public.meals`, `public.food_entries`, `public.milk_feeds`, `public.apply_meal_sync(...)`, `public.apply_food_sync(...)`, `public.pull_all_changes()`, `public.delete_my_cloud_data()`, and account-isolated RLS policies.

- [ ] **Step 1: Add failing queue assertions for RPC responses**

Add cases expecting these normalized client responses:

```js
assert.deepEqual(normalizeSyncResponse({ status: "applied", version: 4 }), { kind: "applied", version: 4 });
assert.deepEqual(normalizeSyncResponse({ status: "conflict", remote: { id: "meal-1", version: 4 } }), { kind: "conflict", remote: { id: "meal-1", version: 4 } });
```

Keep `normalizeSyncResponse` in `js/sync-queue.js`, then run the unit suite and verify it fails before implementing it.

- [ ] **Step 2: Write the migration with account ownership, constraints, and indexes**

Create `supabase/migrations/20260818_feeding_observation.sql`. Every table receives `user_id uuid not null references auth.users(id) on delete cascade`, `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`, `version bigint not null default 1`, and `deleted_at timestamptz` where soft deletion is needed. Use UUID primary keys supplied by clients.

Include these constraints and indexes:

```sql
alter table public.foods add constraint foods_user_normalized_name_key unique (user_id, normalized_name);
alter table public.milk_feeds add constraint milk_feeds_nonnegative check (isfinite(offered_ml) and isfinite(consumed_ml) and offered_ml >= 0 and consumed_ml >= 0 and consumed_ml <= offered_ml);
create index meals_user_date_idx on public.meals (user_id, meal_date, meal_time);
create index food_entries_user_food_idx on public.food_entries (user_id, food_id);
create index food_entries_meal_idx on public.food_entries (meal_id);
create index milk_feeds_meal_idx on public.milk_feeds (meal_id);
create index foods_user_id_idx on public.foods (user_id);
```

Use a composite foreign key `(meal_id, user_id) references public.meals(id, user_id) on delete cascade` on entries and milk feeds, and `(food_id, user_id) references public.foods(id, user_id) on delete cascade` on entries, so a user cannot associate another account's IDs even through a crafted request. Add the required composite uniqueness declarations before these foreign keys.

- [ ] **Step 3: Enforce RLS in the database, not only in client queries**

Enable and force RLS on all four user tables. Use an authenticated all-operations policy with the cached expression `(select auth.uid()) = user_id`, then verify no `anon` policy is created. The policies protect security-definer RPC execution, but browser clients must not receive raw-table write grants: revoke `INSERT`, `UPDATE`, and `DELETE` on all four tables from `authenticated`; grant only `SELECT` and explicit `EXECUTE` permission on the four sync/deletion RPCs.

```sql
alter table public.meals enable row level security;
alter table public.meals force row level security;
create policy "meals are private to their owner" on public.meals
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
```

Repeat the policy for `foods`, `food_entries`, and `milk_feeds`. Do not expose a function that accepts arbitrary `user_id`; derive ownership inside the RPC from `auth.uid()`.

- [ ] **Step 4: Implement exact-version apply RPCs**

Implement `apply_meal_sync(p_meal jsonb, p_entries jsonb, p_milk_feed jsonb, p_expected_version bigint)` as `security definer`, `set search_path = ''`, use fully qualified `public.*` references, and reject calls without `auth.uid()`. On create, insert only when the meal ID is absent for the account and return `{"status":"applied","version":1}`. On update or soft delete, use `where id = ... and user_id = auth.uid() and version = p_expected_version`; increment version in that same statement. If no row changes, return `{"status":"conflict","remote": ...}` with the current complete meal snapshot. Mark removed entry/milk IDs as soft-deleted inside the same function; do not hard-delete history during synchronization.

Implement `apply_food_sync(p_food jsonb, p_expected_version bigint)` with the same ownership and exact-version behavior. Add a companion `pull_all_changes()` RPC that returns the current account's full meals, entries, milk feeds and foods, including soft-deleted rows. The client reconciles these records by stable `{id, version}` rather than a timestamp cursor, so concurrent writes and tombstones cannot be skipped. Add `delete_my_cloud_data()` as a `security definer` function with `set search_path = ''`; it rejects anonymous calls and deletes only rows where `user_id = auth.uid()`, relying on indexed foreign keys and cascades to remove associated children. It must not accept a user ID parameter.

- [ ] **Step 5: Configure and verify the remote project manually**

Create `runtime-config.js` with safe local-only defaults:

```js
window.FEEDING_RUNTIME_CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: ""
};
```

Write `docs/supabase-setup.md` with exact commands: `supabase login`, `supabase link --project-ref <project-ref>`, `supabase db push`, and `supabase gen types typescript --linked > supabase/database.types.ts`. Document that `<project-ref>` is entered only in the operator terminal and not committed. In the Supabase dashboard, enable Email OTP/Magic Link and enter `http://127.0.0.1:4173` plus the production URL as redirect URLs.

Use two real test accounts. Confirm account A cannot `select`, `insert`, `update`, or invoke RPCs for rows with account B's `user_id`; record the checks in `docs/supabase-setup.md`.

- [ ] **Step 6: Commit the secured backend contract**

```bash
git add supabase runtime-config.js docs/supabase-setup.md js/sync-queue.js tests/unit/sync-queue.test.mjs
git commit -m "feat: add private observation sync schema"
```

### Task 4: Implement Auth, Queue Push/Pull, and Conflict Resolution

**Files:**
- Create: `js/supabase-sync.js`
- Modify: `js/local-db.js`
- Modify: `js/sync-queue.js`
- Modify: `tests/unit/sync-queue.test.mjs`
- Modify: `tests/browser/observation-log.spec.mjs`

**Interfaces:**
- Consumes: IndexedDB queue methods, pure response normalization, Supabase RPCs from Task 3, and `window.FEEDING_RUNTIME_CONFIG`.
- Produces: `createSyncService({ db, onStateChange, onDataChange })` and status values `local_only`, `syncing`, `synced`, `pending`, `failed`, `conflict`.

- [ ] **Step 1: Add failing unit tests for queue execution order and account safety**

Test that `syncNow()` sends operations in `createdAt` order, removes only operations whose RPC result is `applied`, persists a conflict copy and retains the source operation when the result is `conflict`, and returns a blocking account-switch result when the queue has active-account operations. Mock the Supabase client with methods returning fixed RPC payloads; do not contact a real project from unit tests.

- [ ] **Step 2: Implement configuration and passwordless auth**

Load the committed `runtime-config.js` before the module app script. In `js/supabase-sync.js`, import the fixed Supabase ESM version only after validating both nonempty runtime values; while the committed defaults are empty, report `local_only` and never throw during app start. Implement `signInWithEmail(email)` through `supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin } })`, restore sessions with `getSession()`, and call `onAuthStateChange` to update account state.

- [ ] **Step 3: Push local operations then pull remote changes**

For each queued meal operation, call `apply_meal_sync` with its last known version. For each food flag change, call `apply_food_sync`. After successfully flushing the queue, call `pull_all_changes()`, reconcile all remote entities in one IndexedDB transaction by stable `{id, version}`, then call `onDataChange()` once. Do not use a timestamp watermark or cursor. A retry uses exponential delays of 1 s, 5 s, and 30 s, then leaves a visible retry action; no background retry silently discards a queue item.

- [ ] **Step 4: Resolve concurrent meals explicitly**

When a `conflict` response arrives, save the remote payload and `createConflictCopy(local, remote)` to `conflicts`. Keep both versions visible in a dedicated conflict panel. `resolveMealConflict(id, "keep-local")` requeues the local snapshot using the remote version; `resolveMealConflict(id, "keep-remote")` replaces the local bundle with the remote snapshot and removes its conflicting operation. Both choices trigger a fresh sync and render pass.

- [ ] **Step 5: Make mocked sync and offline tests pass**

Run `$PNPM_BIN test:unit`, then run focused Playwright cases for offline save, online flush, sync failure and conflict status. Expected: no test relies on a service role key or a live account.

- [ ] **Step 6: Commit sync behavior**

```bash
git add js/supabase-sync.js js/local-db.js js/sync-queue.js tests
git commit -m "feat: sync observation records across devices"
```

### Task 5: Replace the Old Planner Shell With the Cozy Stickerbook System

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `app.js`
- Create: `tests/browser/observation-log.spec.mjs` if it does not already exist

**Interfaces:**
- Consumes: no record data beyond empty UI state.
- Produces: navigation identifiers `today`, `history`, `foods`, `settings`; landmark IDs `#page-today`, `#page-history`, `#page-foods`, `#page-settings`; controls with stable `data-testid` values used by browser tests.

- [ ] **Step 1: Add failing structural browser checks**

Write tests that load the empty app and assert: there is no “周计划”, “准备度”, “发现” or profile page; the default active page is `today`; `记录第一餐` is visible; all top-level navigation buttons have accessible names; and the mobile viewport has a visible bottom tab bar with Today, History and Foods.

- [ ] **Step 2: Verify the existing planner fails those checks**

Run: `$PNPM_BIN exec playwright test tests/browser/observation-log.spec.mjs --grep "empty shell"`

Expected: FAIL because the old HTML contains weekly-plan, readiness, profile and discovery controls.

- [ ] **Step 3: Replace, do not adapt, the old HTML structure**

Rewrite `index.html` into a semantic product shell: compact product heading, `main`, four page sections, a desktop nav and a mobile bottom tab bar, `#mealDrawer` for add/edit, `#dayDetailDialog`, `#authDialog`, `#conflictDialog`, `#deleteMealDialog`, a status toast and an `aria-live` sync status region. Remove all old plan, assessment, profile, discovery, plan-edit and old record dialogs in the same change.

Use exact primary labels: `记录这一餐`, `记录第一餐`, `保存餐食`, `查看单日详情`, `立即同步`, `登录后自动同步`, `保留本机版本`, `保留云端版本`. Do not introduce a hero, marketing copy, risk-warning flow or medical claims.

- [ ] **Step 4: Establish the full visual token system and responsive composition**

Replace old CSS with the Cozy token system from the Global Constraints. Implement these component classes once, then compose pages from them: `.sticker-card`, `.meal-sticker`, `.status-pill`, `.primary-button`, `.secondary-button`, `.calendar-cell`, `.bottom-drawer`, `.empty-sticker`, `.sync-indicator`.

Apply `border: 2px solid var(--ink)` and `box-shadow: 4px 4px 0 var(--ink)` only to major cards and selected controls. Use `--actual` for new-food stickers, `--corrected` for needs-observation stickers, `--mint` for stable foods, and `--sunny` only for the current-day highlight. Every colored status also carries its text label and a small dot or icon.

The signature “贴纸餐次条” is a compact row with a left time tab, center food name and right milk `提供 / 摄入` value. It must be used in Today, calendar cells and day details without changing its underlying semantics. Use one fixed-size CSS geometric bowl sticker only in empty states and completed-save feedback; do not add background decoration or imagery to record forms.

Desktop is a constrained two-column workspace only for History plus selected-day detail. Mobile is a single column; the month grid horizontally scrolls rather than reducing date-cell text below readability. Use 120–220 ms button/drawer transitions, an active-state hard-shadow reduction, and disable nonessential transitions under `prefers-reduced-motion`.

- [ ] **Step 5: Make shell and visual checks pass at desktop and mobile sizes**

Add screenshot assertions at 1440 x 1000 and 390 x 844. Check that the primary action is in the first viewport, text is not overlapped, and the new food/needs-observation/stable labels remain legible without relying on color. Rerun the structural browser suite.

- [ ] **Step 6: Commit the visual foundation**

```bash
git add index.html styles.css app.js tests/browser/observation-log.spec.mjs
git commit -m "feat: add cozy stickerbook observation shell"
```

### Task 6: Build the Meal Drawer and Today Timeline

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `tests/unit/domain.test.mjs`
- Modify: `tests/browser/observation-log.spec.mjs`

**Interfaces:**
- Consumes: `createMealDraft`, `defaultMealTitle`, `validateMealDraft`, `saveMealBundle`, `listMealsByDateRange`, `listFoodSummaries`.
- Produces: `openMealDrawer({ mealId, initialDate })`, `renderMealEntries(draft)`, `saveMealFromDrawer(event)`, `renderTodayPage()`.

- [ ] **Step 1: Add failing form-flow tests**

Add browser cases for:

1. New food “南瓜” creates title “南瓜”, starts with `新食材` and `单独观察` selected, and saves `2 小勺` with `泥状` / `成人勺喂` / `喜欢`.
2. Adding “西兰花” changes the unedited title to “南瓜 + 西兰花”, copies the prior form/method defaults, and allows the second entry to change to `条状/块状手指食物` / `手抓吃`.
3. Editing the title to “午餐” prevents subsequent food additions from overwriting it.
4. A milk feed at 10:00 with 150 offered and 120 consumed renders separately from the 09:10 meal time; 120 consumed against 90 offered shows the inline field error.
5. After saving “南瓜”, reload preserves the meal; when the browser context is offline, saving “西兰花” still succeeds locally and shows `待同步 1 项`.

- [ ] **Step 2: Confirm current UI cannot satisfy the new record model**

Run the focused Playwright test. Expected: FAIL because the old form has one generic food field and no food-level form/method/preference or independent milk time.

- [ ] **Step 3: Implement draft rendering and progressive disclosure**

Use event delegation within `#mealDrawer`. Each food entry always renders: food selector/text input, amount, form, method and five-button preference control. Render `进食顺利` as a two-state segmented control; show its note, single-food observation and `单独观察` controls only when the user selects “不太顺利”, toggles observation, or the food is new. Do not hide a selected advanced value.

Use a `titleTouched` boolean in the draft. Recalculate `defaultMealTitle(entries)` only while `titleTouched === false`. Food selection should first show recently used foods, then searchable existing foods, then a clearly labelled creation action; normalize before lookup and preserve the user-entered display name.

- [ ] **Step 4: Save atomically and render the current day**

On `保存餐食`, map the drawer draft to one `mealBundle`, call `validateMealDraft`, show errors beside the relevant labelled fields, then call `saveMealBundle`. Close the drawer only after the IndexedDB transaction resolves, restore focus to the opener, announce `已保存餐食`, and ask the sync service to flush when authenticated and online. Render Today's meals by `mealTime` ascending with `meal-sticker` rows and include each meal's separate milk time/value only when a milk feed exists.

- [ ] **Step 5: Verify create, reload, and edit-in-place behavior**

Add tests that reopen the meal detail, edit an amount and preference, save, reload, and assert exactly one meal exists with the updated values and unchanged IDs. Run unit and focused browser suites.

- [ ] **Step 6: Commit meal recording**

```bash
git add index.html app.js styles.css js tests
git commit -m "feat: record meals and milk observations"
```

### Task 7: Add Historical Month/Week Views and Day Detail

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `tests/unit/domain.test.mjs`
- Modify: `tests/browser/observation-log.spec.mjs`

**Interfaces:**
- Consumes: `listMealsByDateRange`, `groupMealsForCalendar`, `mealBundle`.
- Produces: `renderHistoryPage()`, `renderMonthGrid()`, `renderWeekTimeline()`, `openDayDetail(date)`.

- [ ] **Step 1: Add failing calendar and detail tests**

Seed three meals on 2026-08-18 and assert the month date cell renders two separate `meal-sticker` previews plus `还有 1 餐`; assert previews include each meal food plus its own `提供 / 摄入` milk value. Click the date cell and assert the detail shows all three meals, each food amount/form/method/preference/observation, and each milk time. Add a test that switches to week view and preserves separate meal rows.

- [ ] **Step 2: Verify the old calendar fails the preview contract**

Run the focused browser test. Expected: FAIL because it renders generic old food chips and cannot represent multiple food entries or associated milk values.

- [ ] **Step 3: Implement range queries and readable calendar layouts**

Compute month bounds in local calendar time and fetch only that range. `groupMealsForCalendar` sorts by `mealTime`, returns `visible: meals.slice(0, 2)` and `remainingCount`, and includes food summaries produced from entries. In a month cell, each preview is a distinct button with accessible name `8月18日 09:10 南瓜，奶提供150毫升，摄入120毫升`; do not merge food or milk across meals.

Month is the default toggle. Week view uses the same `meal-sticker` component in a date-grouped timeline. On desktop, opening a date retains the calendar in the left pane and shows its detail on the right; on mobile it opens `#dayDetailDialog` as a full-height bottom drawer.

- [ ] **Step 4: Implement edit and deletion from single-day detail**

Each detail meal offers `编辑餐食` and `删除餐食`. Editing opens the same drawer with the existing stable IDs. Deletion opens `#deleteMealDialog`, names the meal title and date, and only calls the repository delete after the explicit `删除这餐` action. The local deletion enqueues a soft-delete operation; recalculate food summaries from remaining entries.

- [ ] **Step 5: Run history regression tests**

Run `$PNPM_BIN test:unit` and `$PNPM_BIN exec playwright test tests/browser/observation-log.spec.mjs` at both viewports. Expected: two-preview cap, remaining count, individual meal milk, week switching, detail edit and confirm-delete all PASS.

- [ ] **Step 6: Commit history and detail views**

```bash
git add index.html app.js styles.css js/domain.js tests
git commit -m "feat: browse meal history by day and week"
```

### Task 8: Implement the Food Library, Settings, Auth, and Conflict UI

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `js/local-db.js`
- Modify: `js/supabase-sync.js`
- Modify: `tests/browser/observation-log.spec.mjs`

**Interfaces:**
- Consumes: `listFoodSummaries`, `setFoodFlags`, sync service status/session/conflict methods.
- Produces: `renderFoodLibrary()`, `renderSettings()`, `openAuthDialog()`, `renderConflictDialog(conflict)`.

- [ ] **Step 1: Add failing food-library and account-flow tests**

Add browser tests that assert:

1. Food Library contains “南瓜” with attempt count, latest form/method and a preference trend after two recorded meals.
2. Filters `新食材`, `单独观察`, `需观察`, `已稳定` can be combined and a food status change persists after reload.
3. When runtime config is absent, Settings explains `仅保存在这台设备`; when config is present, it offers `登录后自动同步`.
4. A pending local operation blocks signing into a different mocked account and exposes `先同步或导出本机记录`.
5. A mocked sync conflict opens a dialog that contains both version timestamps and `保留本机版本` / `保留云端版本` actions.

- [ ] **Step 2: Verify the flows fail before implementation**

Run the focused browser cases. Expected: FAIL because the old app has neither food-level summaries nor account/sync views.

- [ ] **Step 3: Render food summaries as evidence, not verdicts**

Build the Food Library from `listFoodSummaries` only. A summary shows: name, attempt count, last tried date, most recent form/method, a five-level distribution or recent sequence, `进食顺利` count, and linked meal dates. Do not label a preference as a medical or permanent conclusion. Persist only the four user-controlled flags (`isNew`, `observeIndividually`, `needsObservation`, `isStable`); derive all counts and trends from entries.

Use compact semantic sticker filters with text plus dots. Food detail opens in a drawer, lists linked meals and permits only explicit flag changes. A single refused meal must not clear `isStable` or set `needsObservation`.

- [ ] **Step 4: Add account, data-control, and conflict panels**

Settings has a compact account card: current email or `未登录`, sync state, pending count, `立即同步`, `登录后自动同步`, `导出数据`, `删除云端数据`, and `退出登录`. Email login validates a standard email address and says `已发送登录链接，请在邮箱中继续` only after Supabase accepts the request. Never display raw backend errors or keys.

`导出数据` serializes only the active account's local meals, entries, milk feeds, foods and flags to a dated JSON download. `删除云端数据` requires a typed confirmation phrase `删除云端记录`, invokes `deleteCloudData()`, then explains that the local copy remains until the user separately clears it. `清除本机数据` is a separate action requiring `清除本机记录`; it clears only IndexedDB records and the local queue after exporting or confirming discard, never calls cloud deletion. The conflict dialog renders local and remote meal data side by side and invokes `resolveMealConflict` only after a choice.

- [ ] **Step 5: Run settings, accessibility, and sync-state tests**

Test keyboard opening and Escape closing for all dialogs, focus return to trigger, visible focus, 44 px action targets, no color-only status, and reduced-motion behavior. Run all unit and browser tests with both no-config and mocked-config fixtures.

- [ ] **Step 6: Commit library and account controls**

```bash
git add index.html app.js styles.css js tests
git commit -m "feat: manage food observations and sync account"
```

### Task 9: Remove Legacy Planner Code and Perform Full Regression

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Modify: `app.js`
- Modify: `docs/superpowers/specs/2026-08-18-complementary-feeding-observation-log-design.md` only if an implementation-discovered behavior needs explicit specification clarification
- Modify: `tests/browser/observation-log.spec.mjs`

**Interfaces:**
- Consumes: all completed interfaces from Tasks 1–8.
- Produces: a clean observation-log-only app, browser snapshots, and a documented manual two-account RLS check.

- [ ] **Step 1: Add regression guards against legacy product behavior**

Add tests that assert the rendered HTML and executable source do not expose `weekly-feeding-plans`, `feeding-assessment`, `准备度评估`, `恢复推荐计划`, `发现`, `辅食周计划`, or plan-generation buttons. Assert no storage migration reads old records, because the confirmed product decision is to start clean.

- [ ] **Step 2: Remove old planner implementation in one focused change**

Delete all planner templates, readiness/profile logic, recipes, adjustment generation, `localStorage` persistence, old dialogs, plan calendar rendering and their CSS selectors. Keep only generic date/time/HTML escaping helpers when they are still used by the new modules. Do not delete untracked user files or directories; modify only the named application files.

- [ ] **Step 3: Run automated test, visual, and console checks**

Run:

```bash
$PNPM_BIN test:unit
$PNPM_BIN exec playwright test
git diff --check
```

Start the static app with `python3 -m http.server 4173 --directory .`. Capture desktop (1440 x 1000) and mobile (390 x 844) screenshots for Today with records, History month with multi-meal date, Food Library filtered to `需观察`, and Settings signed out. Inspect that: the primary action is visible without scrolling; month cells preserve separate meal rows; the sticker palette remains semantic; text does not overlap; console logs no uncaught errors.

- [ ] **Step 4: Perform real two-account isolation smoke test**

Using the deployed Supabase project, sign in as account A, create a meal, then sign in as account B in a separate browser context. Verify B's Today, History and Food Library do not show A's record. Attempt direct table/RPC reads from B only through the browser client; expected result is an empty set or RLS rejection, never A's data. Document the date, tested accounts as `A`/`B` only, and pass/fail result in `docs/supabase-setup.md`; do not record emails, tokens or food-record content.

- [ ] **Step 5: Commit the completed replacement and validation**

```bash
git add index.html styles.css app.js js supabase tests package.json playwright.config.mjs docs runtime-config.js .gitignore
git commit -m "feat: complete feeding observation recorder"
```

## Plan Self-Review

### Spec Coverage

- Core non-planning record model, food amount/form/method/preference and independent bottle-feed time: Task 6.
- Today timeline and today-food history status: Task 6.
- Separate-meal month preview, week view, date detail, editing and confirmed deletion: Task 7.
- New-food suggestion, food flags, food search/filter and evidence-based food summaries: Tasks 2, 6 and 8.
- Offline-first behavior, login, account ownership, sync queue, conflict choice, export, delete-cloud-data and account-switch safety: Tasks 2–4 and 8.
- Cozy Stickerbook visual system, accessibility, responsiveness and screenshot review: Task 5 and Task 9.
- RLS, foreign-key/index discipline and two-account isolation verification: Task 3 and Task 9.
- Old planner removal without deleting unrelated user files: Task 9.

### Placeholder Scan

Checked for incomplete markers, deferred work, vague error-handling steps and unresolved interface names. The plan names all modules, store names, RPCs, statuses, test cases and commit boundaries; external Supabase values are intentionally operator-supplied secrets/identifiers and are documented as prerequisites rather than repository placeholders.

### Type Consistency

`mealBundle`, `meal`, `foodEntry`, `milkFeed`, `syncOperation`, `expectedVersion`, and sync status values are declared once in Shared Interfaces and used with the same names in every task. Sync writes use a whole-meal version, matching the confirmed product rule that concurrent edits to one meal need user-visible resolution.
