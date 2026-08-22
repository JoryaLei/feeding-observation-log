import { createConflictCopy, normalizeFoodName, normalizeNutritionTags, summarizeFood } from "./domain.js";
import { enqueueOperation } from "./sync-queue.js";

const DATABASE_NAME = "feeding-observation-v1";
const DATABASE_VERSION = 1;
export const ACCOUNT_SYNC_MODE = Object.freeze({
  ENABLED: "enabled",
  LOCAL_ARCHIVE: "local_archive_after_cloud_delete",
  LOCAL_ARCHIVE_UNCONFIRMED: "local_archive_cloud_delete_unconfirmed"
});
let lastOperationTimestamp = 0;

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error ?? new Error("IndexedDB request failed")), { once: true });
  });
}

function transactionResult(transaction) {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve(), { once: true });
    transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("IndexedDB transaction aborted")), { once: true });
    transaction.addEventListener("error", () => reject(transaction.error ?? new Error("IndexedDB transaction failed")), { once: true });
  });
}

function createId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function now() {
  return new Date().toISOString();
}

function operationTimestamp() {
  lastOperationTimestamp = Math.max(Date.now(), lastOperationTimestamp + 1);
  return new Date(lastOperationTimestamp).toISOString();
}

function hasNewerVersion(incoming, existing) {
  return Number(incoming?.version ?? -1) > Number(existing?.version ?? -1);
}

function sameOperation(left, right) {
  return left?.id === right?.id
    && left?.createdAt === right?.createdAt
    && left?.expectedVersion === right?.expectedVersion
    && JSON.stringify(left?.payload) === JSON.stringify(right?.payload);
}

function ensureChildOwnership(meal, entry) {
  return { ...entry, mealId: meal.id, accountId: meal.accountId };
}

function accountSyncSettingId(accountId) {
  return `account-sync-mode:${accountId}`;
}

async function accountSyncEnabled(transaction, accountId) {
  const setting = await requestResult(transaction.objectStore("settings").get(accountSyncSettingId(accountId)));
  return !setting || setting.mode === ACCOUNT_SYNC_MODE.ENABLED;
}

async function readAll(storeOrIndex, query) {
  return requestResult(storeOrIndex.getAll(query));
}

async function replaceEntityOperation(transaction, operation) {
  const operations = transaction.objectStore("syncOperations");
  const accountOperations = await readAll(operations.index("accountId"), operation.accountId);
  const matching = accountOperations.filter((pending) => (
    pending.entityType === operation.entityType && pending.entityId === operation.entityId
  ));
  const next = enqueueOperation(matching, operation);

  for (const pending of matching) operations.delete(pending.id);
  for (const pending of next) operations.put(pending);
}

async function ensureFood(transaction, entry, accountId) {
  const foods = transaction.objectStore("foods");
  const normalizedName = normalizeFoodName(entry.foodName);
  if (!normalizedName) return { entry, food: null };

  const existing = await requestResult(foods.index("accountNormalizedName").get([accountId, normalizedName]));
  if (existing) return { entry: { ...entry, foodId: existing.id }, food: null };

  const foodId = entry.foodId ?? createId();
  const food = {
    id: foodId,
    accountId,
    name: String(entry.foodName).trim(),
    normalizedName,
    isNew: entry.isNewSuggestion ?? true,
    observeIndividually: entry.observeIndividually ?? Boolean(entry.isNewSuggestion),
    needsObservation: false,
    isStable: false,
    nutritionTags: normalizeNutritionTags(entry.nutritionTags),
    version: 0,
    createdAt: now(),
    updatedAt: now()
  };
  foods.put(food);
  return { entry: { ...entry, foodId }, food };
}

export async function openObservationDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.addEventListener("upgradeneeded", () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("meals")) {
        const store = db.createObjectStore("meals", { keyPath: "id" });
        store.createIndex("accountId", "accountId");
        store.createIndex("date", "date");
        store.createIndex("updatedAt", "updatedAt");
        store.createIndex("accountDate", ["accountId", "date"]);
      }
      if (!db.objectStoreNames.contains("foodEntries")) {
        const store = db.createObjectStore("foodEntries", { keyPath: "id" });
        store.createIndex("mealId", "mealId");
        store.createIndex("foodId", "foodId");
        store.createIndex("accountFood", ["accountId", "foodId"]);
      }
      if (!db.objectStoreNames.contains("milkFeeds")) {
        const store = db.createObjectStore("milkFeeds", { keyPath: "id" });
        store.createIndex("mealId", "mealId");
      }
      if (!db.objectStoreNames.contains("foods")) {
        const store = db.createObjectStore("foods", { keyPath: "id" });
        store.createIndex("accountNormalizedName", ["accountId", "normalizedName"], { unique: true });
      }
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "id" });
      if (!db.objectStoreNames.contains("syncOperations")) {
        const store = db.createObjectStore("syncOperations", { keyPath: "id" });
        store.createIndex("accountId", "accountId");
        store.createIndex("createdAt", "createdAt");
      }
      if (!db.objectStoreNames.contains("conflicts")) {
        const store = db.createObjectStore("conflicts", { keyPath: "id" });
        store.createIndex("accountId", "accountId");
        store.createIndex("createdAt", "createdAt");
      }
    }, { once: true });
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error ?? new Error("Unable to open IndexedDB")), { once: true });
  });
}

export async function saveMealBundle(db, bundle, { enqueue = true } = {}) {
  const meal = bundle?.meal;
  if (!meal?.id || !meal.accountId) throw new Error("A meal id and accountId are required");

  const transaction = db.transaction(["meals", "foodEntries", "milkFeeds", "foods", "settings", "syncOperations"], "readwrite");
  const completion = transactionResult(transaction);
  try {
    const mealStore = transaction.objectStore("meals");
    const foodEntries = transaction.objectStore("foodEntries");
    const milkFeeds = transaction.objectStore("milkFeeds");
    const [previousMeal, previousEntries, previousMilkFeeds] = await Promise.all([
      requestResult(mealStore.get(meal.id)),
      readAll(foodEntries.index("mealId"), meal.id),
      readAll(milkFeeds.index("mealId"), meal.id)
    ]);
    const persistedMeal = { ...meal, updatedAt: now() };
    const entries = [];
    const newFoods = [];
    for (const entry of bundle.entries ?? []) {
      const ownedEntry = ensureChildOwnership(persistedMeal, entry);
      const resolved = await ensureFood(transaction, ownedEntry, persistedMeal.accountId);
      entries.push(resolved.entry);
      if (resolved.food) newFoods.push(resolved.food);
    }
    const milkFeed = bundle.milkFeed ? ensureChildOwnership(persistedMeal, bundle.milkFeed) : null;

    mealStore.put(persistedMeal);
    const entryIds = new Set(entries.map((entry) => entry.id));
    for (const entry of previousEntries) {
      if (!entryIds.has(entry.id)) foodEntries.delete(entry.id);
    }
    for (const entry of entries) foodEntries.put(entry);
    for (const previousMilkFeed of previousMilkFeeds) {
      if (previousMilkFeed.id !== milkFeed?.id) milkFeeds.delete(previousMilkFeed.id);
    }
    if (milkFeed) milkFeeds.put(milkFeed);

    if (enqueue && await accountSyncEnabled(transaction, persistedMeal.accountId)) {
      for (const food of newFoods) {
        await replaceEntityOperation(transaction, {
          id: createId(),
          accountId: persistedMeal.accountId,
          entityType: "food",
          entityId: food.id,
          kind: "create",
          payload: food,
          expectedVersion: 0,
          createdAt: operationTimestamp()
        });
      }
      await replaceEntityOperation(transaction, {
        id: createId(),
        accountId: persistedMeal.accountId,
        entityType: "meal",
        entityId: persistedMeal.id,
        kind: previousMeal ? "update" : "create",
        payload: { meal: persistedMeal, entries, milkFeed },
        expectedVersion: previousMeal?.version ?? 0,
        createdAt: operationTimestamp()
      });
    }
    await completion;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function softDeleteMealBundle(db, mealId, { enqueue = true } = {}) {
  const transaction = db.transaction(["meals", "foodEntries", "milkFeeds", "settings", "syncOperations"], "readwrite");
  const completion = transactionResult(transaction);
  try {
    const meals = transaction.objectStore("meals");
    const foodEntries = transaction.objectStore("foodEntries");
    const milkFeeds = transaction.objectStore("milkFeeds");
    const [meal, entries, milkFeedRecords] = await Promise.all([
      requestResult(meals.get(mealId)),
      readAll(foodEntries.index("mealId"), mealId),
      readAll(milkFeeds.index("mealId"), mealId)
    ]);
    if (!meal || meal.deletedAt) {
      await completion;
      return false;
    }

    const deletedAt = now();
    const deletedMeal = { ...meal, deletedAt, updatedAt: deletedAt };
    const deletedEntries = entries.map((entry) => ({ ...entry, deletedAt, updatedAt: deletedAt }));
    const deletedMilkFeeds = milkFeedRecords.map((milkFeed) => ({ ...milkFeed, deletedAt, updatedAt: deletedAt }));
    meals.put(deletedMeal);
    for (const entry of deletedEntries) foodEntries.put(entry);
    for (const milkFeed of deletedMilkFeeds) milkFeeds.put(milkFeed);

    if (enqueue && await accountSyncEnabled(transaction, deletedMeal.accountId)) {
      await replaceEntityOperation(transaction, {
        id: createId(),
        accountId: deletedMeal.accountId,
        entityType: "meal",
        entityId: deletedMeal.id,
        kind: "delete",
        payload: {
          meal: deletedMeal,
          entries: deletedEntries,
          milkFeed: deletedMilkFeeds.find((milkFeed) => !milkFeed.deletedAt) ?? deletedMilkFeeds[0] ?? null
        },
        expectedVersion: meal.version ?? 0,
        createdAt: operationTimestamp()
      });
    }
    await completion;
    return true;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function listMealsByDateRange(db, startDate, endDate) {
  const transaction = db.transaction("meals", "readonly");
  const meals = await readAll(transaction.objectStore("meals").index("date"), IDBKeyRange.bound(startDate, endDate));
  await transactionResult(transaction);
  return meals
    .filter((meal) => !meal.deletedAt)
    .sort((left, right) => String(left.date).localeCompare(String(right.date)) || String(left.mealTime).localeCompare(String(right.mealTime)));
}

export async function getMealBundle(db, mealId) {
  const transaction = db.transaction(["meals", "foodEntries", "milkFeeds"], "readonly");
  const [meal, entries, milkFeeds] = await Promise.all([
    requestResult(transaction.objectStore("meals").get(mealId)),
    readAll(transaction.objectStore("foodEntries").index("mealId"), mealId),
    readAll(transaction.objectStore("milkFeeds").index("mealId"), mealId)
  ]);
  await transactionResult(transaction);
  if (!meal || meal.deletedAt) return null;
  return {
    meal,
    entries: entries
      .filter((entry) => !entry.deletedAt)
      .sort((left, right) => Number(left.sortOrder ?? left.position ?? 0) - Number(right.sortOrder ?? right.position ?? 0) || String(left.id).localeCompare(String(right.id))),
    milkFeed: milkFeeds.find((milkFeed) => !milkFeed.deletedAt) ?? null
  };
}

export async function listFoodSummaries(db) {
  const transaction = db.transaction(["foods", "foodEntries", "meals"], "readonly");
  const [foods, entries, meals] = await Promise.all([
    readAll(transaction.objectStore("foods")),
    readAll(transaction.objectStore("foodEntries")),
    readAll(transaction.objectStore("meals"))
  ]);
  await transactionResult(transaction);
  const mealsById = new Map(meals.filter((meal) => !meal.deletedAt).map((meal) => [meal.id, meal]));
  const visibleEntries = entries.filter((entry) => !entry.deletedAt).flatMap((entry) => {
    const meal = mealsById.get(entry.mealId);
    if (!meal || entry.accountId !== meal.accountId) return [];
    return meal ? [{
      ...entry,
      date: meal.date,
      mealTime: meal.mealTime,
      mealTitle: meal.title,
      mealCreatedAt: meal.createdAt,
      mealAccountId: meal.accountId
    }] : [];
  });
  const collator = new Intl.Collator("zh-CN");
  return foods
    .map((food) => summarizeFood({ ...food, nutritionTags: normalizeNutritionTags(food.nutritionTags) }, visibleEntries))
    .sort((left, right) => collator.compare(left.name ?? "", right.name ?? ""));
}

export async function setFoodFlags(db, foodId, flags) {
  const transaction = db.transaction(["foods", "settings", "syncOperations"], "readwrite");
  const completion = transactionResult(transaction);
  try {
    const foods = transaction.objectStore("foods");
    const food = await requestResult(foods.get(foodId));
    if (!food) throw new Error(`Unknown food: ${foodId}`);
    const updatedFood = {
      ...food,
      ...flags,
      nutritionTags: Object.hasOwn(flags, "nutritionTags")
        ? normalizeNutritionTags(flags.nutritionTags)
        : normalizeNutritionTags(food.nutritionTags),
      updatedAt: now()
    };
    foods.put(updatedFood);
    if (await accountSyncEnabled(transaction, updatedFood.accountId)) {
      await replaceEntityOperation(transaction, {
        id: createId(),
        accountId: updatedFood.accountId,
        entityType: "food",
        entityId: updatedFood.id,
        kind: "update",
        payload: updatedFood,
        expectedVersion: food.version ?? 0,
        createdAt: operationTimestamp()
      });
    }
    await completion;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function listPendingOperations(db, accountId) {
  const transaction = db.transaction("syncOperations", "readonly");
  const operations = await readAll(transaction.objectStore("syncOperations").index("accountId"), accountId);
  await transactionResult(transaction);
  return operations.sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)) || String(left.id).localeCompare(String(right.id)));
}

export async function replacePendingOperations(db, accountId, operations) {
  const transaction = db.transaction("syncOperations", "readwrite");
  const completion = transactionResult(transaction);
  try {
    const store = transaction.objectStore("syncOperations");
    const existing = await readAll(store.index("accountId"), accountId);
    for (const operation of existing) store.delete(operation.id);
    for (const operation of operations ?? []) store.put({ ...operation, accountId });
    await completion;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function getAccountSyncMode(db, accountId) {
  if (!accountId) return ACCOUNT_SYNC_MODE.ENABLED;
  const transaction = db.transaction("settings", "readonly");
  const setting = await requestResult(transaction.objectStore("settings").get(accountSyncSettingId(accountId)));
  await transactionResult(transaction);
  return setting?.mode ?? ACCOUNT_SYNC_MODE.ENABLED;
}

export async function suspendAccountSyncAfterCloudDelete(db, accountId, { confirmed = false } = {}) {
  if (!accountId || accountId === "local") throw new Error("An authenticated account is required for cloud deletion");
  const transaction = db.transaction(["settings", "syncOperations", "conflicts"], "readwrite");
  const completion = transactionResult(transaction);
  try {
    const mode = confirmed ? ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE : ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE_UNCONFIRMED;
    transaction.objectStore("settings").put({
      id: accountSyncSettingId(accountId),
      accountId,
      mode,
      updatedAt: now()
    });
    for (const storeName of ["syncOperations", "conflicts"]) {
      const store = transaction.objectStore(storeName);
      const records = await readAll(store.index("accountId"), accountId);
      for (const record of records) store.delete(record.id);
    }
    await completion;
    return mode;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function confirmAccountCloudDeletion(db, accountId) {
  const transaction = db.transaction("settings", "readwrite");
  const completion = transactionResult(transaction);
  try {
    transaction.objectStore("settings").put({
      id: accountSyncSettingId(accountId),
      accountId,
      mode: ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE,
      updatedAt: now()
    });
    await completion;
    return ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function prepareAccountForCloudReupload(db, accountId) {
  if (!accountId || accountId === "local") throw new Error("An authenticated account is required for cloud upload");
  const storeNames = ["meals", "foodEntries", "milkFeeds", "foods", "settings", "syncOperations", "conflicts"];
  const transaction = db.transaction(storeNames, "readwrite");
  const completion = transactionResult(transaction);
  try {
    const [meals, entries, milkFeeds, foods, operations, conflicts] = await Promise.all([
      readAll(transaction.objectStore("meals")),
      readAll(transaction.objectStore("foodEntries")),
      readAll(transaction.objectStore("milkFeeds")),
      readAll(transaction.objectStore("foods")),
      readAll(transaction.objectStore("syncOperations").index("accountId"), accountId),
      readAll(transaction.objectStore("conflicts").index("accountId"), accountId)
    ]);
    const operationStore = transaction.objectStore("syncOperations");
    for (const operation of operations) operationStore.delete(operation.id);
    for (const conflict of conflicts) transaction.objectStore("conflicts").delete(conflict.id);

    const activeFoods = foods.filter((food) => food.accountId === accountId && !food.deletedAt);
    for (const food of activeFoods) {
      operationStore.put({
        id: createId(),
        accountId,
        entityType: "food",
        entityId: food.id,
        kind: "create",
        payload: food,
        expectedVersion: 0,
        createdAt: operationTimestamp()
      });
    }

    const activeMeals = meals.filter((meal) => meal.accountId === accountId && !meal.deletedAt);
    for (const meal of activeMeals) {
      const mealEntries = entries
        .filter((entry) => entry.accountId === accountId && entry.mealId === meal.id && !entry.deletedAt)
        .sort((left, right) => Number(left.sortOrder ?? left.position ?? 0) - Number(right.sortOrder ?? right.position ?? 0) || String(left.id).localeCompare(String(right.id)));
      const milkFeed = milkFeeds.find((feed) => feed.accountId === accountId && feed.mealId === meal.id && !feed.deletedAt) ?? null;
      operationStore.put({
        id: createId(),
        accountId,
        entityType: "meal",
        entityId: meal.id,
        kind: "create",
        payload: { meal, entries: mealEntries, milkFeed },
        expectedVersion: 0,
        createdAt: operationTimestamp()
      });
    }

    transaction.objectStore("settings").put({
      id: accountSyncSettingId(accountId),
      accountId,
      mode: ACCOUNT_SYNC_MODE.ENABLED,
      updatedAt: now()
    });
    await completion;
    return { foods: activeFoods.length, meals: activeMeals.length };
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

function moveBundleToAccount(bundle, accountId) {
  if (!bundle) return bundle;
  return {
    ...bundle,
    meal: bundle.meal ? { ...bundle.meal, accountId } : bundle.meal,
    entries: (bundle.entries ?? []).map((entry) => ({ ...entry, accountId })),
    milkFeed: bundle.milkFeed ? { ...bundle.milkFeed, accountId } : bundle.milkFeed
  };
}

function moveOperationToAccount(operation, accountId) {
  const payload = operation.entityType === "meal"
    ? moveBundleToAccount(operation.payload, accountId)
    : { ...operation.payload, accountId };
  return { ...operation, accountId, payload };
}

function moveConflictToAccount(conflict, accountId) {
  return {
    ...conflict,
    accountId,
    local: moveBundleToAccount(conflict.local, accountId),
    remote: moveBundleToAccount(conflict.remote, accountId),
    localCopy: conflict.localCopy ? { ...conflict.localCopy, accountId } : conflict.localCopy
  };
}

export async function claimLocalDataForAccount(db, accountId) {
  if (!accountId || accountId === "local") return { claimed: false };
  const storeNames = ["meals", "foodEntries", "milkFeeds", "foods", "syncOperations", "conflicts"];
  const transaction = db.transaction(storeNames, "readwrite");
  const completion = transactionResult(transaction);
  try {
    const records = {};
    for (const storeName of storeNames) {
      records[storeName] = await readAll(transaction.objectStore(storeName));
    }
    const hasLocalData = storeNames.some((storeName) => records[storeName].some((record) => record.accountId === "local"));
    if (!hasLocalData) {
      await completion;
      return { claimed: false };
    }
    const targetHasData = storeNames.some((storeName) => records[storeName].some((record) => record.accountId === accountId));
    if (targetHasData) {
      try { transaction.abort(); } catch { /* Read-only decision; abort avoids an unnecessary commit. */ }
      await completion.catch(() => {});
      return { claimed: false, reason: "target_has_data" };
    }

    for (const storeName of ["meals", "foodEntries", "milkFeeds", "foods"]) {
      const store = transaction.objectStore(storeName);
      for (const entity of records[storeName]) {
        if (entity.accountId === "local") store.put({ ...entity, accountId });
      }
    }
    for (const operation of records.syncOperations) {
      if (operation.accountId === "local") transaction.objectStore("syncOperations").put(moveOperationToAccount(operation, accountId));
    }
    for (const conflict of records.conflicts) {
      if (conflict.accountId === "local") transaction.objectStore("conflicts").put(moveConflictToAccount(conflict, accountId));
    }
    await completion;
    return { claimed: true };
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function acknowledgeOperation(db, operation, version) {
  const transaction = db.transaction(["syncOperations", "meals", "foods"], "readwrite");
  const completion = transactionResult(transaction);
  try {
    const operations = transaction.objectStore("syncOperations");
    const currentOperation = await requestResult(operations.get(operation.id));
    if (sameOperation(currentOperation, operation)) {
      operations.delete(operation.id);
    } else if (currentOperation && currentOperation.accountId === operation.accountId) {
      operations.put({
        ...currentOperation,
        expectedVersion: version,
        kind: currentOperation.kind === "create" ? "update" : currentOperation.kind
      });
    }

    const storeName = operation.entityType === "meal" ? "meals" : "foods";
    const store = transaction.objectStore(storeName);
    const entity = await requestResult(store.get(operation.entityId));
    if (entity && entity.accountId === operation.accountId) {
      store.put({ ...entity, version });
    }
    await completion;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function saveMealConflict(db, operation, remoteBundle) {
  const local = operation.payload;
  const remoteMeal = remoteBundle?.meal;
  if (!local?.meal?.id || !remoteMeal?.id) throw new Error("A complete local and remote meal are required for conflict storage");

  const transaction = db.transaction("conflicts", "readwrite");
  const completion = transactionResult(transaction);
  try {
    transaction.objectStore("conflicts").put({
      id: `conflict-${operation.id}`,
      operationId: operation.id,
      accountId: operation.accountId,
      entityType: "meal",
      sourceMealId: local.meal.id,
      local,
      remote: remoteBundle,
      localCopy: createConflictCopy(local.meal, remoteMeal),
      createdAt: now(),
      updatedAt: now()
    });
    await completion;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function saveFoodConflict(db, operation, remoteFood) {
  const local = operation.payload;
  if (!local?.id || !remoteFood?.id) throw new Error("Complete local and remote foods are required for conflict storage");
  const transaction = db.transaction("conflicts", "readwrite");
  const completion = transactionResult(transaction);
  try {
    transaction.objectStore("conflicts").put({
      id: `conflict-${operation.id}`,
      operationId: operation.id,
      accountId: operation.accountId,
      entityType: "food",
      sourceFoodId: local.id,
      local,
      remote: remoteFood,
      createdAt: now(),
      updatedAt: now()
    });
    await completion;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function listSyncConflicts(db, accountId) {
  const transaction = db.transaction("conflicts", "readonly");
  const conflicts = await readAll(transaction.objectStore("conflicts").index("accountId"), accountId);
  await transactionResult(transaction);
  return conflicts.sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)) || String(left.id).localeCompare(String(right.id)));
}

export const listMealConflicts = listSyncConflicts;

export async function reconcileRemoteChanges(db, accountId, remote) {
  const transaction = db.transaction(["meals", "foodEntries", "milkFeeds", "foods"], "readwrite");
  const completion = transactionResult(transaction);
  let changed = 0;
  try {
    const collections = [
      ["meals", remote?.meals],
      ["foodEntries", remote?.entries ?? remote?.foodEntries],
      ["milkFeeds", remote?.milkFeeds],
      ["foods", remote?.foods]
    ];
    for (const [storeName, entities] of collections) {
      const store = transaction.objectStore(storeName);
      for (const entity of entities ?? []) {
        if (!entity?.id || entity.accountId !== accountId) continue;
        const normalizedEntity = storeName === "foodEntries"
          ? { ...entity, sortOrder: entity.sortOrder ?? entity.position ?? 0 }
          : entity;
        const existing = await requestResult(store.get(normalizedEntity.id));
        if (hasNewerVersion(normalizedEntity, existing)) {
          store.put(normalizedEntity);
          changed += 1;
        }
      }
    }
    await completion;
    return changed;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function resolveStoredMealConflict(db, accountId, conflictIdOrMealId, choice) {
  if (choice !== "keep-local" && choice !== "keep-remote") throw new Error("Unknown conflict choice");
  const transaction = db.transaction(["conflicts", "syncOperations", "meals", "foodEntries", "milkFeeds"], "readwrite");
  const completion = transactionResult(transaction);
  try {
    const conflictStore = transaction.objectStore("conflicts");
    const conflicts = await readAll(conflictStore.index("accountId"), accountId);
    const conflict = conflicts.find((entry) => entry.id === conflictIdOrMealId || entry.sourceMealId === conflictIdOrMealId);
    if (!conflict) throw new Error("Unknown meal conflict");

    const operations = transaction.objectStore("syncOperations");
    const matchingOperations = (await readAll(operations.index("accountId"), accountId)).filter((operation) => (
      operation.entityType === "meal" && operation.entityId === conflict.sourceMealId
    ));

    if (choice === "keep-local") {
      const latestOperation = matchingOperations.reduce((latest, operation) => (
        !latest || String(operation.createdAt).localeCompare(String(latest.createdAt)) > 0 ? operation : latest
      ), null);
      for (const operation of matchingOperations) operations.delete(operation.id);
      operations.put({
        id: createId(),
        accountId,
        entityType: "meal",
        entityId: conflict.local.meal.id,
        kind: "update",
        payload: latestOperation?.payload ?? conflict.local,
        expectedVersion: conflict.remote.meal.version,
        createdAt: now()
      });
    } else {
      const remote = conflict.remote;
      const mealStore = transaction.objectStore("meals");
      const entryStore = transaction.objectStore("foodEntries");
      const milkStore = transaction.objectStore("milkFeeds");
      const remoteEntries = remote.entries ?? [];
      const remoteMilkFeed = remote.milkFeed ?? null;
      const previousEntries = await readAll(entryStore.index("mealId"), remote.meal.id);
      const previousMilkFeeds = await readAll(milkStore.index("mealId"), remote.meal.id);

      mealStore.put({ ...remote.meal, accountId });
      const entryIds = new Set(remoteEntries.map((entry) => entry.id));
      for (const entry of previousEntries) {
        if (!entryIds.has(entry.id)) entryStore.delete(entry.id);
      }
      for (const entry of remoteEntries) entryStore.put({ ...entry, accountId, mealId: remote.meal.id });
      for (const milkFeed of previousMilkFeeds) {
        if (milkFeed.id !== remoteMilkFeed?.id) milkStore.delete(milkFeed.id);
      }
      if (remoteMilkFeed) milkStore.put({ ...remoteMilkFeed, accountId, mealId: remote.meal.id });
      for (const operation of matchingOperations) operations.delete(operation.id);
    }

    conflictStore.delete(conflict.id);
    await completion;
    return conflict;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function resolveStoredFoodConflict(db, accountId, conflictIdOrFoodId, choice) {
  if (choice !== "keep-local" && choice !== "keep-remote") throw new Error("Unknown conflict choice");
  const transaction = db.transaction(["conflicts", "syncOperations", "foods"], "readwrite");
  const completion = transactionResult(transaction);
  try {
    const conflictStore = transaction.objectStore("conflicts");
    const conflicts = await readAll(conflictStore.index("accountId"), accountId);
    const conflict = conflicts.find((entry) => entry.id === conflictIdOrFoodId || entry.sourceFoodId === conflictIdOrFoodId);
    if (!conflict || conflict.entityType !== "food") throw new Error("Unknown food conflict");

    const operations = transaction.objectStore("syncOperations");
    const matchingOperations = (await readAll(operations.index("accountId"), accountId)).filter((operation) => (
      operation.entityType === "food" && operation.entityId === conflict.sourceFoodId
    ));
    if (choice === "keep-local") {
      const latestOperation = matchingOperations.reduce((latest, operation) => (
        !latest || String(operation.createdAt).localeCompare(String(latest.createdAt)) > 0 ? operation : latest
      ), null);
      for (const operation of matchingOperations) operations.delete(operation.id);
      operations.put({
        id: createId(),
        accountId,
        entityType: "food",
        entityId: conflict.sourceFoodId,
        kind: "update",
        payload: latestOperation?.payload ?? conflict.local,
        expectedVersion: conflict.remote.version,
        createdAt: now()
      });
    } else {
      transaction.objectStore("foods").put({ ...conflict.remote, accountId });
      for (const operation of matchingOperations) operations.delete(operation.id);
    }
    conflictStore.delete(conflict.id);
    await completion;
    return conflict;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function hasPendingOperationsForOtherAccount(db, accountId) {
  const transaction = db.transaction("syncOperations", "readonly");
  const operations = await readAll(transaction.objectStore("syncOperations"));
  await transactionResult(transaction);
  return operations.some((operation) => operation.accountId !== accountId);
}

export async function exportAccountData(db, accountId) {
  if (!accountId) throw new Error("An accountId is required for export");
  const storeNames = ["meals", "foodEntries", "milkFeeds", "foods"];
  const transaction = db.transaction(storeNames, "readonly");
  const records = await Promise.all(storeNames.map((storeName) => readAll(transaction.objectStore(storeName))));
  await transactionResult(transaction);
  const [meals, entries, milkFeeds, foods] = records.map((collection) => (
    collection.filter((record) => record.accountId === accountId)
  ));
  return {
    format: "feeding-observation-export-v1",
    exportedAt: now(),
    accountId,
    meals,
    entries,
    milkFeeds,
    foods
  };
}

export async function clearAccountLocalData(db, accountId) {
  if (!accountId) throw new Error("An accountId is required for local clearing");
  const storeNames = ["meals", "foodEntries", "milkFeeds", "foods", "settings", "syncOperations", "conflicts"];
  const transaction = db.transaction(storeNames, "readwrite");
  const completion = transactionResult(transaction);
  try {
    let deleted = 0;
    for (const storeName of storeNames) {
      const store = transaction.objectStore(storeName);
      const records = await readAll(store);
      for (const record of records) {
        if (record.accountId !== accountId) continue;
        store.delete(record.id);
        deleted += 1;
      }
    }
    await completion;
    return deleted;
  } catch (error) {
    try { transaction.abort(); } catch { /* Transaction may already be complete. */ }
    await completion.catch(() => {});
    throw error;
  }
}

export async function clearObservationDbForTest() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.addEventListener("success", () => resolve(), { once: true });
    request.addEventListener("error", () => reject(request.error ?? new Error("Unable to clear IndexedDB")), { once: true });
    request.addEventListener("blocked", () => reject(new Error("IndexedDB deletion blocked by an open connection")), { once: true });
  });
}
