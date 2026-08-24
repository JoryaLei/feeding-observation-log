import test from "node:test";
import assert from "node:assert/strict";
import {
  enqueueOperation,
  mergeRemoteMeal,
  canSwitchAccount,
  normalizeSyncResponse
} from "../../js/sync-queue.js";
import { createSyncService } from "../../js/supabase-sync.js";
import {
  ACCOUNT_SYNC_MODE,
  clearAccountLocalData,
  getAccountSyncMode,
  listPendingOperations,
  openObservationDb,
  saveMealBundle,
  setFoodFlags
} from "../../js/local-db.js";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";

const accountId = "account-1";
const create = { id: "op-1", accountId, entityType: "meal", entityId: "meal-1", kind: "create", payload: { title: "南瓜" } };

async function freshDb() {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  return openObservationDb();
}

function bundle(id, title, version = 0, owner = accountId) {
  return {
    meal: { id, accountId: owner, date: "2026-08-18", mealTime: "09:10", title, version },
    entries: [],
    milkFeed: null
  };
}

function createClient(responses, sessionAccountId = accountId) {
  const calls = [];
  const currentAccount = () => (typeof sessionAccountId === "function" ? sessionAccountId() : sessionAccountId);
  let authStateChange = null;
  return {
    calls,
    async emitAuthStateChange() {
      const current = currentAccount();
      const user = typeof current === "object" ? current : current ? { id: current } : null;
      authStateChange?.("SIGNED_IN", user ? { user } : null);
      await Promise.resolve();
      await Promise.resolve();
    },
    auth: {
      getSession: async () => {
        const current = currentAccount();
        const user = typeof current === "object" ? current : current ? { id: current } : null;
        return { data: { session: user ? { user } : null }, error: null };
      },
      onAuthStateChange: (callback) => {
        authStateChange = callback;
        return { data: { subscription: { unsubscribe() {} } } };
      },
      signOut: async () => ({ error: null })
    },
    rpc: async (name, args) => {
      calls.push({ name, args });
      const response = responses.shift();
      return response ?? { data: { status: "applied", version: 1 }, error: null };
    }
  };
}

test("an edit replaces an unsent create for the same meal", () => {
  const queue = enqueueOperation([create], { ...create, id: "op-2", kind: "update", payload: { title: "南瓜 + 米糊" } });
  assert.deepEqual(queue, [{ ...create, payload: { title: "南瓜 + 米糊" } }]);
});

test("delete supersedes the pending create", () => {
  assert.deepEqual(enqueueOperation([create], { ...create, id: "op-2", kind: "delete" }), []);
});

test("a remote record with the same version is ignored", () => {
  const local = { id: "meal-1", version: 2, title: "南瓜" };
  assert.deepEqual(mergeRemoteMeal(local, { ...local }), { kind: "ignored", meal: local });
});

test("a different remote version returns a conflict", () => {
  const result = mergeRemoteMeal({ id: "meal-1", version: 2, title: "南瓜" }, { id: "meal-1", version: 3, title: "南瓜 + 米糊" });
  assert.equal(result.kind, "conflict");
});

test("account switching is blocked by active account operations", () => {
  assert.deepEqual(canSwitchAccount({ activeAccountId: accountId, nextAccountId: "account-2", pendingOperations: [create] }), { allowed: false, reason: "pending_operations" });
});

test("applied RPC responses are normalized for the sync queue", () => {
  assert.deepEqual(normalizeSyncResponse({ status: "applied", version: 4 }), { kind: "applied", version: 4 });
});

test("conflict RPC responses preserve the remote snapshot", () => {
  assert.deepEqual(normalizeSyncResponse({ status: "conflict", remote: { id: "meal-1", version: 4 } }), { kind: "conflict", remote: { id: "meal-1", version: 4 } });
});

test("Magic Link keeps the GitHub Pages application path", async () => {
  const db = await freshDb();
  const authCalls = [];
  const service = createSyncService({
    db,
    client: {
      auth: {
        signInWithOtp: async (options) => {
          authCalls.push(options);
          return { data: {}, error: null };
        }
      }
    },
    location: new URL("https://newgh.smartx.com/pages/zhuoya-lei/feeding-observation-log/?sync-check=4#page-settings")
  });

  await service.signInWithEmail("parent@example.com");

  assert.deepEqual(authCalls[0].options, {
    emailRedirectTo: "https://newgh.smartx.com/pages/zhuoya-lei/feeding-observation-log/"
  });
});

test("syncNow sends queued operations in createdAt order and removes only applied operations", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-later", "晚一些"));
  await saveMealBundle(db, bundle("meal-earlier", "早一些"));
  const queued = await listPendingOperations(db, accountId);
  const transaction = db.transaction("syncOperations", "readwrite");
  transaction.objectStore("syncOperations").put({ ...queued[0], createdAt: "2026-08-18T10:00:00.000Z" });
  transaction.objectStore("syncOperations").put({ ...queued[1], createdAt: "2026-08-18T09:00:00.000Z" });
  await new Promise((resolve, reject) => {
    transaction.addEventListener("complete", resolve, { once: true });
    transaction.addEventListener("error", () => reject(transaction.error), { once: true });
  });

  const client = createClient([
    { data: { status: "applied", version: 1 }, error: null },
    { data: null, error: new Error("network unavailable") }
  ]);
  const service = createSyncService({ db, client, retryDelays: [] });
  const result = await service.syncNow();

  assert.equal(result.status, "failed");
  assert.deepEqual(client.calls.map((call) => call.args.p_meal.id), ["meal-earlier", "meal-later"]);
  assert.deepEqual((await listPendingOperations(db, accountId)).map((operation) => operation.entityId), ["meal-later"]);
  db.close();
});

test("a meal conflict retains its source operation and persists both snapshots", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-1", "本机南瓜", 2));
  const client = createClient([{
    data: {
      status: "conflict",
      remote: {
        id: "meal-1", accountId, date: "2026-08-18", mealTime: "09:10", title: "云端南瓜", version: 3,
        entries: [], milkFeed: null
      }
    },
    error: null
  }]);
  const service = createSyncService({ db, client, retryDelays: [] });
  const result = await service.syncNow();

  assert.equal(result.status, "conflict");
  assert.equal((await listPendingOperations(db, accountId)).length, 1);
  const conflicts = await service.listConflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].local.meal.title, "本机南瓜");
  assert.equal(conflicts[0].remote.meal.title, "云端南瓜");
  assert.match(conflicts[0].localCopy.title, /冲突副本/);
  db.close();
});

test("a successful flush pulls full remote state once and reconciles by version", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-1", "本机南瓜"));
  let renders = 0;
  const client = createClient([
    { data: { status: "applied", version: 1 }, error: null },
    {
      data: {
        meals: [{ id: "meal-1", accountId, date: "2026-08-18", mealTime: "09:10", title: "云端南瓜", version: 2 }],
        entries: [], milkFeeds: [], foods: []
      },
      error: null
    }
  ]);
  const service = createSyncService({ db, client, onDataChange: () => { renders += 1; }, retryDelays: [] });
  const result = await service.syncNow();

  assert.equal(result.status, "synced");
  assert.deepEqual(client.calls.map((call) => call.name), ["apply_meal_sync", "pull_all_changes"]);
  assert.equal(renders, 1);
  const transaction = db.transaction("meals", "readonly");
  const meal = await new Promise((resolve, reject) => {
    const request = transaction.objectStore("meals").get("meal-1");
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error), { once: true });
  });
  assert.equal(meal.title, "云端南瓜");
  assert.equal(meal.version, 2);
  db.close();
});

test("a new food syncs before the meal that references it", async () => {
  const db = await freshDb();
  await saveMealBundle(db, {
    meal: { id: "meal-1", accountId, date: "2026-08-18", mealTime: "09:10", title: "南瓜" },
    entries: [{ id: "entry-1", foodId: "food-1", foodName: "南瓜", amount: "2 小勺" }],
    milkFeed: null
  });
  const client = createClient([
    { data: { status: "applied", version: 1 }, error: null },
    { data: { status: "applied", version: 1 }, error: null },
    { data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }
  ]);
  const service = createSyncService({ db, client, accountId, retryDelays: [] });

  await service.syncNow();
  assert.deepEqual(client.calls.map((call) => call.name), ["apply_food_sync", "apply_meal_sync", "pull_all_changes"]);
  assert.equal(client.calls[1].args.p_entries[0].foodId, "food-1");
  db.close();
});

test("editing a newly created food preserves its RPC priority before the dependent meal", async () => {
  const db = await freshDb();
  await saveMealBundle(db, {
    meal: { id: "meal-1", accountId, date: "2026-08-18", mealTime: "09:10", title: "南瓜" },
    entries: [{ id: "entry-1", foodId: "food-1", foodName: "南瓜", amount: "2 小勺" }],
    milkFeed: null
  });
  await setFoodFlags(db, "food-1", { needsObservation: true });
  const client = createClient([
    { data: { status: "applied", version: 1 }, error: null },
    { data: { status: "applied", version: 1 }, error: null },
    { data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }
  ]);
  const service = createSyncService({ db, client, accountId, retryDelays: [] });

  await service.syncNow();
  assert.deepEqual(client.calls.map((call) => call.name), ["apply_food_sync", "apply_meal_sync", "pull_all_changes"]);
  assert.equal(client.calls[0].args.p_food.needsObservation, true);
  db.close();
});

test("a mismatched authenticated session cannot flush another active account's queue", async () => {
  const db = await freshDb();
  const activeAccountId = "account-2";
  await saveMealBundle(db, bundle("meal-1", "本机南瓜", 0, activeAccountId));
  const client = createClient([], accountId);
  const service = createSyncService({ db, client, accountId: activeAccountId, retryDelays: [] });

  const result = await service.syncNow();
  assert.deepEqual(result, {
    status: "pending",
    accountId: activeAccountId,
    authenticatedAccountId: accountId,
    reason: "pending_operations",
    canRetry: true,
    pendingSessionSwitch: true
  });
  assert.deepEqual(client.calls, []);
  assert.equal((await listPendingOperations(db, activeAccountId)).length, 1);
  db.close();
});

test("session restoration automatically performs one guarded queue flush", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-1", "本机南瓜"));
  const client = createClient([
    { data: { status: "applied", version: 1 }, error: null },
    { data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }
  ]);
  const service = createSyncService({ db, client, retryDelays: [] });

  const result = await service.initialize();
  assert.equal(result.status, "synced");
  assert.deepEqual(client.calls.map((call) => call.name), ["apply_meal_sync", "pull_all_changes"]);
  db.close();
});

test("overlapping syncNow calls share one flush and do not resend operations", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-1", "本机南瓜"));
  const client = createClient([
    { data: { status: "applied", version: 1 }, error: null },
    { data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }
  ]);
  const service = createSyncService({ db, client, accountId, retryDelays: [] });

  const first = service.syncNow();
  const second = service.syncNow();
  assert.strictEqual(first, second);
  await first;
  assert.deepEqual(client.calls.map((call) => call.name), ["apply_meal_sync", "pull_all_changes"]);
  db.close();
});

test("keeping a local conflict requeues it with the remote version before a fresh sync", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-1", "本机南瓜", 2));
  const client = createClient([
    {
      data: {
        status: "conflict",
        remote: { id: "meal-1", accountId, date: "2026-08-18", mealTime: "09:10", title: "云端南瓜", version: 3, entries: [], milkFeed: null }
      },
      error: null
    },
    { data: { status: "applied", version: 4 }, error: null },
    { data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }
  ]);
  const service = createSyncService({ db, client, retryDelays: [] });
  await service.syncNow();
  await saveMealBundle(db, bundle("meal-1", "本机南瓜（更新）", 2));
  const result = await service.resolveMealConflict("meal-1", "keep-local");

  assert.equal(result.status, "synced");
  assert.equal(client.calls[1].args.p_expected_version, 3);
  assert.equal(client.calls[1].args.p_meal.title, "本机南瓜（更新）");
  assert.equal((await listPendingOperations(db, accountId)).length, 0);
  assert.equal((await service.listConflicts()).length, 0);
  db.close();
});

test("account switching is blocked while the active account has queued operations", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-1", "本机南瓜"));
  const service = createSyncService({ db, client: createClient([]), accountId, retryDelays: [] });

  assert.deepEqual(await service.switchAccount("account-2"), { allowed: false, reason: "pending_operations" });
  db.close();
});

test("clearing a blocked account's local queue resumes the authenticated session without cross-account upload", async () => {
  const db = await freshDb();
  const nextAccountId = "account-2";
  let currentSession = { id: accountId, email: "old@example.com" };
  const client = createClient([{ data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }], () => currentSession);
  const service = createSyncService({ db, client, accountId, retryDelays: [] });

  await service.initialize();
  await saveMealBundle(db, bundle("meal-1", "旧账号南瓜", 0, accountId));
  currentSession = { id: nextAccountId, email: "new@example.com" };

  const blocked = await service.syncNow();
  assert.equal(blocked.pendingSessionSwitch, true);
  assert.equal(service.getState().accountId, accountId);
  assert.equal(service.getState().email, "old@example.com");
  assert.equal((await listPendingOperations(db, accountId)).length, 1);

  await clearAccountLocalData(db, accountId);
  const resumed = await service.resumeAuthenticatedSession();

  assert.equal(resumed.status, "synced");
  assert.equal(service.getState().accountId, nextAccountId);
  assert.equal((await listPendingOperations(db, accountId)).length, 0);
  assert.deepEqual(client.calls.map((call) => call.name), ["pull_all_changes"]);
  db.close();
});

test("returning authentication to the retained account emits the cleared pending-switch state", async () => {
  const db = await freshDb();
  const nextAccountId = "account-2";
  let currentSession = { id: accountId, email: "old@example.com" };
  const states = [];
  const client = createClient([], () => currentSession);
  const service = createSyncService({
    db,
    client,
    accountId,
    onStateChange: (state) => states.push(state),
    retryDelays: []
  });

  await service.initialize();
  await saveMealBundle(db, bundle("meal-1", "旧账号南瓜", 0, accountId));
  currentSession = { id: nextAccountId, email: "new@example.com" };
  const blocked = await service.syncNow();

  assert.equal(blocked.pendingSessionSwitch, true);
  assert.equal(states.at(-1).pendingSessionSwitch, true);
  currentSession = { id: accountId, email: "old@example.com" };
  await client.emitAuthStateChange();

  assert.deepEqual(states.at(-1), {
    status: "pending",
    accountId,
    email: "old@example.com",
    authenticatedAccountId: accountId,
    reason: "pending_operations",
    canRetry: true
  });
  assert.equal(service.getState().pendingSessionSwitch, undefined);
  assert.deepEqual(client.calls, []);
  db.close();
});

test("first login atomically claims local records and queued payloads before sync", async () => {
  const db = await freshDb();
  await saveMealBundle(db, {
    meal: { id: "meal-local", accountId: "local", date: "2026-08-18", mealTime: "09:10", title: "本机南瓜", version: 0 },
    entries: [{ id: "entry-local", accountId: "local", mealId: "meal-local", foodId: "food-local", foodName: "南瓜", amount: "2 小勺" }],
    milkFeed: { id: "milk-local", accountId: "local", mealId: "meal-local", feedTime: "10:00", offeredMl: 150, consumedMl: 120 }
  });
  const client = createClient([
    { data: { status: "applied", version: 1 }, error: null },
    { data: { status: "applied", version: 1 }, error: null },
    { data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }
  ]);
  const service = createSyncService({ db, client, retryDelays: [] });

  await service.initialize();
  assert.equal(service.getState().accountId, accountId);
  assert.equal((await listPendingOperations(db, "local")).length, 0);
  assert.equal((await listPendingOperations(db, accountId)).length, 0);
  assert.equal(client.calls[1].args.p_meal.accountId, accountId);
  assert.equal(client.calls[1].args.p_entries[0].accountId, accountId);
  assert.equal(client.calls[1].args.p_milk_feed.accountId, accountId);

  const transaction = db.transaction(["meals", "foodEntries", "milkFeeds", "foods"], "readonly");
  const accountIds = await Promise.all(["meals", "foodEntries", "milkFeeds", "foods"].map((storeName) => new Promise((resolve, reject) => {
    const request = transaction.objectStore(storeName).getAll();
    request.addEventListener("success", () => resolve(request.result.map((record) => record.accountId)), { once: true });
    request.addEventListener("error", () => reject(request.error), { once: true });
  })));
  assert.deepEqual(accountIds, [[accountId], [accountId], [accountId], [accountId]]);

  db.close();
});

test("first login leaves local data untouched when the target account already has data", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-local", "本机南瓜", 0, "local"));
  await saveMealBundle(db, bundle("meal-cloud", "已有云端副本"));
  const service = createSyncService({ db, client: createClient([]), retryDelays: [] });

  await service.initialize();
  assert.equal(service.getState().accountId, null);
  assert.equal(service.getState().reason, "local_data_conflict");
  assert.equal((await listPendingOperations(db, "local")).length, 1);
  assert.equal((await listPendingOperations(db, accountId)).length, 1);
  db.close();
});

test("a food conflict is explicitly resolvable and no longer blocks the queue", async () => {
  const db = await freshDb();
  await saveMealBundle(db, {
    meal: { id: "meal-food-conflict", accountId, date: "2026-08-18", mealTime: "09:10", title: "南瓜" },
    entries: [{ id: "entry-food-conflict", foodId: "food-conflict", foodName: "南瓜", amount: "2 小勺" }],
    milkFeed: null
  });
  await setFoodFlags(db, "food-conflict", { needsObservation: true });
  const client = createClient([
    {
      data: {
        status: "conflict",
        remote: {
          id: "food-conflict", accountId, name: "南瓜", normalizedName: "南瓜",
          isNew: false, observeIndividually: false, needsObservation: false, isStable: true,
          version: 3, updatedAt: "2026-08-18T09:30:00.000Z"
        }
      },
      error: null
    },
    { data: { status: "applied", version: 4 }, error: null },
    { data: { status: "applied", version: 1 }, error: null },
    { data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }
  ]);
  const service = createSyncService({ db, client, accountId, retryDelays: [] });

  const blocked = await service.syncNow();
  assert.equal(blocked.status, "conflict");
  const [conflict] = await service.listConflicts();
  assert.equal(conflict.entityType, "food");
  assert.equal(conflict.local.needsObservation, true);
  assert.equal(conflict.remote.isStable, true);

  const resolved = await service.resolveFoodConflict(conflict.id, "keep-local");
  assert.equal(resolved.status, "synced");
  assert.equal(client.calls[1].name, "apply_food_sync");
  assert.equal(client.calls[1].args.p_expected_version, 3);
  assert.equal(client.calls[1].args.p_food.needsObservation, true);
  assert.equal((await service.listConflicts()).length, 0);
  assert.equal((await listPendingOperations(db, accountId)).length, 0);
  db.close();
});

test("cloud deletion makes retained records local-only until explicit re-enable", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-archive", "本机南瓜"));
  const client = createClient([
    { data: { status: "deleted" }, error: null },
    { data: { status: "applied", version: 1 }, error: null },
    { data: { meals: [], entries: [], milkFeeds: [], foods: [] }, error: null }
  ]);
  const service = createSyncService({ db, client, accountId, retryDelays: [] });
  const context = { accountId, authenticatedAccountId: accountId };

  const deleted = await service.deleteCloudData(context);
  assert.equal(deleted.status, "deleted");
  assert.equal(await getAccountSyncMode(db, accountId), ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE);
  assert.equal((await listPendingOperations(db, accountId)).length, 0);

  await saveMealBundle(db, bundle("meal-archive", "只改本机"));
  assert.equal((await listPendingOperations(db, accountId)).length, 0);
  const paused = await service.syncNow();
  assert.equal(paused.reason, ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE);
  assert.deepEqual(client.calls.map((call) => call.name), ["delete_my_cloud_data"]);
  assert.deepEqual(client.calls[0].args, { p_expected_account_id: accountId });

  const resumed = await service.resumeCloudSync(context);
  assert.equal(resumed.status, "synced");
  assert.deepEqual(client.calls.map((call) => call.name), ["delete_my_cloud_data", "apply_meal_sync", "pull_all_changes"]);
  db.close();
});

test("cloud deletion refuses a stale authenticated account context", async () => {
  const db = await freshDb();
  await saveMealBundle(db, bundle("meal-stale-delete", "旧账号南瓜"));
  const client = createClient([], "account-2");
  const service = createSyncService({ db, client, accountId, retryDelays: [] });

  const result = await service.deleteCloudData({ accountId, authenticatedAccountId: accountId });
  assert.equal(result.status, "pending");
  assert.equal(result.reason, "account_changed");
  assert.deepEqual(client.calls, []);
  assert.equal((await listPendingOperations(db, accountId)).length, 1);
  db.close();
});

test("sign out clears both accepted and authenticated identities", async () => {
  const db = await freshDb();
  const service = createSyncService({ db, client: createClient([]), accountId, retryDelays: [] });
  await service.initialize();
  const state = await service.signOut();
  assert.equal(state.accountId, null);
  assert.equal(state.authenticatedAccountId, undefined);
  assert.equal(state.reason, "sign_in_required");
  db.close();
});
