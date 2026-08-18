import { normalizeFoodName, summarizeFood } from "./domain.js";
import { enqueueOperation } from "./sync-queue.js";

const DATABASE_NAME = "feeding-observation-v1";
const DATABASE_VERSION = 1;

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

function ensureChildOwnership(meal, entry) {
  return { ...entry, mealId: meal.id, accountId: meal.accountId };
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
  if (!normalizedName) return entry;

  const existing = await requestResult(foods.index("accountNormalizedName").get([accountId, normalizedName]));
  if (existing) return { ...entry, foodId: existing.id };

  const foodId = entry.foodId ?? createId();
  foods.put({
    id: foodId,
    accountId,
    name: String(entry.foodName).trim(),
    normalizedName,
    isNew: entry.isNewSuggestion ?? true,
    observeIndividually: entry.observeIndividually ?? Boolean(entry.isNewSuggestion),
    needsObservation: false,
    isStable: false,
    createdAt: now(),
    updatedAt: now()
  });
  return { ...entry, foodId };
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

  const transaction = db.transaction(["meals", "foodEntries", "milkFeeds", "foods", "syncOperations"], "readwrite");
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
    for (const entry of bundle.entries ?? []) {
      const ownedEntry = ensureChildOwnership(persistedMeal, entry);
      entries.push(await ensureFood(transaction, ownedEntry, persistedMeal.accountId));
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

    if (enqueue) {
      await replaceEntityOperation(transaction, {
        id: createId(),
        accountId: persistedMeal.accountId,
        entityType: "meal",
        entityId: persistedMeal.id,
        kind: previousMeal ? "update" : "create",
        payload: { meal: persistedMeal, entries, milkFeed },
        expectedVersion: previousMeal?.version ?? 0,
        createdAt: now()
      });
    }
    await completion;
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

export async function listFoodSummaries(db) {
  const transaction = db.transaction(["foods", "foodEntries", "meals"], "readonly");
  const [foods, entries, meals] = await Promise.all([
    readAll(transaction.objectStore("foods")),
    readAll(transaction.objectStore("foodEntries")),
    readAll(transaction.objectStore("meals"))
  ]);
  await transactionResult(transaction);
  const mealsById = new Map(meals.filter((meal) => !meal.deletedAt).map((meal) => [meal.id, meal]));
  const visibleEntries = entries.flatMap((entry) => {
    const meal = mealsById.get(entry.mealId);
    return meal ? [{ ...entry, date: meal.date, mealTime: meal.mealTime }] : [];
  });
  const collator = new Intl.Collator("zh-CN");
  return foods
    .map((food) => summarizeFood(food, visibleEntries))
    .sort((left, right) => collator.compare(left.name ?? "", right.name ?? ""));
}

export async function setFoodFlags(db, foodId, flags) {
  const transaction = db.transaction(["foods", "syncOperations"], "readwrite");
  const completion = transactionResult(transaction);
  try {
    const foods = transaction.objectStore("foods");
    const food = await requestResult(foods.get(foodId));
    if (!food) throw new Error(`Unknown food: ${foodId}`);
    const updatedFood = { ...food, ...flags, updatedAt: now() };
    foods.put(updatedFood);
    await replaceEntityOperation(transaction, {
      id: createId(),
      accountId: updatedFood.accountId,
      entityType: "food",
      entityId: updatedFood.id,
      kind: "update",
      payload: updatedFood,
      expectedVersion: food.version ?? 0,
      createdAt: now()
    });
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

export async function hasPendingOperationsForOtherAccount(db, accountId) {
  const transaction = db.transaction("syncOperations", "readonly");
  const operations = await readAll(transaction.objectStore("syncOperations"));
  await transactionResult(transaction);
  return operations.some((operation) => operation.accountId !== accountId);
}

export async function clearObservationDbForTest() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.addEventListener("success", () => resolve(), { once: true });
    request.addEventListener("error", () => reject(request.error ?? new Error("Unable to clear IndexedDB")), { once: true });
    request.addEventListener("blocked", () => reject(new Error("IndexedDB deletion blocked by an open connection")), { once: true });
  });
}
