import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  ACCOUNT_SYNC_MODE,
  clearAccountLocalData,
  clearObservationDbForTest,
  exportAccountData,
  getAccountSyncMode,
  getMealBundle,
  hasPendingOperationsForOtherAccount,
  listFoodSummaries,
  listMealsByDateRange,
  listPendingOperations,
  openObservationDb,
  prepareAccountForCloudReupload,
  saveMealBundle,
  setFoodFlags,
  softDeleteMealBundle,
  suspendAccountSyncAfterCloudDelete
} from "../../js/local-db.js";

async function freshDb() {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
  return openObservationDb();
}

function mealBundle(title = "南瓜") {
  return {
    meal: { id: "meal-1", accountId: "local", date: "2026-08-18", mealTime: "09:10", title, version: 1 },
    entries: [{ id: "entry-1", accountId: "wrong-account", mealId: "meal-1", foodId: "food-1", foodName: "南瓜", amount: "2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢", isSmooth: true }],
    milkFeed: { id: "milk-1", accountId: "wrong-account", mealId: "meal-1", feedTime: "10:00", offeredMl: 150, consumedMl: 120 }
  };
}

test("saving a meal bundle persists entries, milk, and ordered food/meal operations atomically", async () => {
  const db = await freshDb();
  await saveMealBundle(db, mealBundle());

  assert.equal((await listMealsByDateRange(db, "2026-08-18", "2026-08-18")).length, 1);
  const persistedBundle = await getMealBundle(db, "meal-1");
  assert.equal(persistedBundle.meal.id, "meal-1");
  assert.equal(persistedBundle.entries[0].id, "entry-1");
  assert.equal(persistedBundle.milkFeed.id, "milk-1");
  assert.deepEqual((await listPendingOperations(db, "local")).map((operation) => operation.entityType), ["food", "meal"]);
  const childTransaction = db.transaction(["foodEntries", "milkFeeds"], "readonly");
  const [entry] = await new Promise((resolve, reject) => {
    const request = childTransaction.objectStore("foodEntries").getAll();
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error), { once: true });
  });
  const [milkFeed] = await new Promise((resolve, reject) => {
    const request = childTransaction.objectStore("milkFeeds").getAll();
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error), { once: true });
  });
  assert.equal(entry.accountId, "local");
  assert.equal(milkFeed.accountId, "local");

  db.close();
  const reopened = await openObservationDb();
  const [meal] = await listMealsByDateRange(reopened, "2026-08-18", "2026-08-18");
  assert.equal(meal.id, "meal-1");
  assert.deepEqual((await listPendingOperations(reopened, "local")).map((operation) => operation.entityType), ["food", "meal"]);
  reopened.close();
});

test("an update coalesces into the newest pending create for the meal", async () => {
  const db = await freshDb();
  await saveMealBundle(db, mealBundle());
  await saveMealBundle(db, mealBundle("南瓜 + 米糊"));

  const operations = await listPendingOperations(db, "local");
  assert.equal(operations.length, 2);
  const mealOperation = operations.find((operation) => operation.entityType === "meal");
  assert.equal(mealOperation.kind, "create");
  assert.equal(mealOperation.payload.meal.title, "南瓜 + 米糊");
  db.close();
});

test("updating a meal removes child records omitted by the newest bundle", async () => {
  const db = await freshDb();
  const initial = mealBundle();
  initial.entries.push({
    id: "entry-2", accountId: "local", mealId: "meal-1", foodId: "food-2", foodName: "西兰花",
    amount: "1 小勺", form: "碎末/颗粒", method: "手抓吃", preference: "一般", isSmooth: true
  });
  await saveMealBundle(db, initial);
  await saveMealBundle(db, { ...mealBundle("南瓜"), milkFeed: null });

  const childTransaction = db.transaction(["foodEntries", "milkFeeds"], "readonly");
  const entries = await new Promise((resolve, reject) => {
    const request = childTransaction.objectStore("foodEntries").index("mealId").getAll("meal-1");
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error), { once: true });
  });
  const milkFeeds = await new Promise((resolve, reject) => {
    const request = childTransaction.objectStore("milkFeeds").index("mealId").getAll("meal-1");
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error), { once: true });
  });
  assert.deepEqual(entries.map((entry) => entry.id), ["entry-1"]);
  assert.deepEqual(milkFeeds, []);
  assert.deepEqual((await listFoodSummaries(db)).map((food) => [food.name, food.count]), [["南瓜", 1], ["西兰花", 0]]);
  db.close();
});

test("meal bundles and food summaries exclude soft-deleted child records", async () => {
  const db = await freshDb();
  await saveMealBundle(db, mealBundle());

  const transaction = db.transaction(["foodEntries", "milkFeeds"], "readwrite");
  transaction.objectStore("foodEntries").put({
    id: "entry-deleted", accountId: "local", mealId: "meal-1", foodId: "food-deleted",
    foodName: "墓碑食材", amount: "1 小勺", deletedAt: "2026-08-19T00:00:00.000Z"
  });
  transaction.objectStore("milkFeeds").put({
    ...mealBundle().milkFeed,
    deletedAt: "2026-08-19T00:00:00.000Z"
  });
  await new Promise((resolve, reject) => {
    transaction.addEventListener("complete", resolve, { once: true });
    transaction.addEventListener("error", () => reject(transaction.error), { once: true });
    transaction.addEventListener("abort", () => reject(transaction.error), { once: true });
  });

  const persistedBundle = await getMealBundle(db, "meal-1");
  assert.deepEqual(persistedBundle.entries.map((entry) => entry.id), ["entry-1"]);
  assert.equal(persistedBundle.milkFeed, null);
  assert.deepEqual((await listFoodSummaries(db)).map((food) => [food.name, food.count]), [["南瓜", 1]]);
  db.close();
});

test("food summaries derive history and food flags create a food operation", async () => {
  const db = await freshDb();
  await saveMealBundle(db, mealBundle());

  const [beforeFlags] = await listFoodSummaries(db);
  assert.equal(beforeFlags.id, "food-1");
  assert.equal(beforeFlags.accountId, "local");
  assert.equal(beforeFlags.name, "南瓜");
  assert.equal(beforeFlags.normalizedName, "南瓜");
  assert.equal(beforeFlags.count, 1);
  assert.equal(beforeFlags.lastEntry.id, "entry-1");
  assert.equal(beforeFlags.lastEntry.date, "2026-08-18");
  assert.equal(beforeFlags.lastEntry.mealTime, "09:10");
  assert.equal(beforeFlags.lastEntry.mealId, "meal-1");
  assert.equal(beforeFlags.lastEntry.mealTitle, "南瓜");

  await setFoodFlags(db, "food-1", { needsObservation: true, isNew: false });
  const [summary] = await listFoodSummaries(db);
  assert.equal(summary.needsObservation, true);
  assert.equal(summary.isNew, false);
  assert.equal((await listPendingOperations(db, "local")).length, 2);
  db.close();
});

test("new food saves normalized tags and a very-not-smooth attempt", async () => {
  const db = await freshDb();
  await saveMealBundle(db, {
    ...mealBundle(),
    entries: [{
      ...mealBundle().entries[0],
      feedingEase: "很不顺利",
      nutritionTags: ["膳食纤维", "碳水", "未知标签"]
    }]
  });

  const [food] = await listFoodSummaries(db);
  assert.deepEqual(food.nutritionTags, ["碳水", "膳食纤维"]);
  assert.equal((await getMealBundle(db, "meal-1")).entries[0].feedingEase, "很不顺利");
  db.close();
});

test("food summary picks the newer meal when meal times are equal", async () => {
  const db = await freshDb();
  await saveMealBundle(db, {
    ...mealBundle(),
    meal: { ...mealBundle().meal, createdAt: "2026-08-18T01:10:00.000Z" }
  });
  await saveMealBundle(db, {
    meal: { ...mealBundle().meal, id: "meal-2", createdAt: "2026-08-18T01:11:00.000Z" },
    entries: [{ ...mealBundle().entries[0], id: "entry-2", mealId: "meal-2", form: "碎末/颗粒", method: "手抓吃" }],
    milkFeed: null
  });

  const [summary] = await listFoodSummaries(db);
  assert.equal(summary.count, 2);
  assert.equal(summary.lastEntry.id, "entry-2");
  assert.equal(summary.lastEntry.form, "碎末/颗粒");
  assert.equal(summary.lastEntry.method, "手抓吃");
  db.close();
});

test("food summaries and linked meals never cross account boundaries for the same food name", async () => {
  const db = await freshDb();
  const accountA = "account-a";
  const accountB = "account-b";
  await saveMealBundle(db, {
    meal: { id: "meal-a", accountId: accountA, date: "2026-08-18", mealTime: "09:10", title: "A 的南瓜餐", version: 1 },
    entries: [{ id: "entry-a", accountId: accountA, mealId: "meal-a", foodId: "food-a", foodName: " 南瓜 ", amount: "A 的 2 小勺", form: "泥状", method: "成人勺喂", preference: "喜欢", isSmooth: true }],
    milkFeed: null
  });
  await saveMealBundle(db, {
    meal: { id: "meal-b", accountId: accountB, date: "2026-08-19", mealTime: "10:20", title: "B 的南瓜餐", version: 1 },
    entries: [{ id: "entry-b", accountId: accountB, mealId: "meal-b", foodId: "food-b", foodName: "南瓜", amount: "B 的 3 小勺", form: "糖状", method: "手抓吃", preference: "很喜欢", isSmooth: true }],
    milkFeed: null
  });

  const summariesBeforePoison = await listFoodSummaries(db);
  const foodA = summariesBeforePoison.find((food) => food.accountId === accountA);
  const foodB = summariesBeforePoison.find((food) => food.accountId === accountB);
  const transaction = db.transaction("foodEntries", "readwrite");
  transaction.objectStore("foodEntries").put({
    id: "entry-b-linked-to-a", accountId: accountB, mealId: "meal-a", foodId: foodB.id,
    foodName: "南瓜", amount: "不可泄露 A 餐", form: "其他", method: "其他", preference: "一般", isSmooth: false
  });
  transaction.objectStore("foodEntries").put({
    id: "entry-a-linked-to-b", accountId: accountA, mealId: "meal-b", foodId: foodB.id,
    foodName: "南瓜", amount: "不可泄露 B 餐", form: "其他", method: "其他", preference: "一般", isSmooth: false
  });
  await new Promise((resolve, reject) => {
    transaction.addEventListener("complete", resolve, { once: true });
    transaction.addEventListener("error", () => reject(transaction.error), { once: true });
    transaction.addEventListener("abort", () => reject(transaction.error), { once: true });
  });

  const summaries = await listFoodSummaries(db);
  const accountASummary = summaries.find((food) => food.id === foodA.id);
  const accountBSummary = summaries.find((food) => food.id === foodB.id);
  assert.deepEqual(accountASummary.entries.map((entry) => [entry.mealId, entry.mealTitle, entry.amount]), [
    ["meal-a", "A 的南瓜餐", "A 的 2 小勺"]
  ]);
  assert.deepEqual(accountBSummary.entries.map((entry) => [entry.mealId, entry.mealTitle, entry.amount]), [
    ["meal-b", "B 的南瓜餐", "B 的 3 小勺"]
  ]);
  assert.equal(accountASummary.count, 1);
  assert.equal(accountBSummary.count, 1);
  db.close();
});

test("soft deleting a meal hides its bundle, tombstones children, and recalculates food summaries", async () => {
  const db = await freshDb();
  await saveMealBundle(db, mealBundle());

  await softDeleteMealBundle(db, "meal-1");

  assert.deepEqual(await listMealsByDateRange(db, "2026-08-18", "2026-08-18"), []);
  assert.equal(await getMealBundle(db, "meal-1"), null);
  assert.deepEqual((await listFoodSummaries(db)).map((food) => [food.name, food.count]), [["南瓜", 0]]);

  const transaction = db.transaction(["meals", "foodEntries", "milkFeeds"], "readonly");
  const read = (store) => new Promise((resolve, reject) => {
    const request = transaction.objectStore(store).getAll();
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error), { once: true });
  });
  const [meals, entries, milkFeeds] = await Promise.all([read("meals"), read("foodEntries"), read("milkFeeds")]);
  assert.ok(meals[0].deletedAt);
  assert.ok(entries[0].deletedAt);
  assert.ok(milkFeeds[0].deletedAt);
  assert.deepEqual((await listPendingOperations(db, "local")).filter((operation) => operation.entityType === "meal"), []);
  db.close();
});

test("pending operations belonging to a different account are detected", async () => {
  const db = await freshDb();
  await saveMealBundle(db, mealBundle());
  assert.equal(await hasPendingOperationsForOtherAccount(db, "account-1"), true);
  assert.equal(await hasPendingOperationsForOtherAccount(db, "local"), false);
  db.close();
});

test("account export and local clearing never cross account boundaries", async () => {
  const db = await freshDb();
  await saveMealBundle(db, mealBundle());
  await saveMealBundle(db, {
    ...mealBundle("其他账号"),
    meal: { ...mealBundle("其他账号").meal, id: "meal-2", accountId: "account-2" },
    entries: [{ ...mealBundle("其他账号").entries[0], id: "entry-2", mealId: "meal-2", foodId: "food-2", accountId: "account-2", foodName: "西兰花" }],
    milkFeed: null
  });

  const exported = await exportAccountData(db, "local");
  assert.equal(exported.accountId, "local");
  assert.deepEqual(exported.meals.map((meal) => meal.id), ["meal-1"]);
  assert.deepEqual(exported.entries.map((entry) => entry.id), ["entry-1"]);
  assert.deepEqual(exported.foods.map((food) => food.id), ["food-1"]);
  assert.equal("syncOperations" in exported, false);

  await clearAccountLocalData(db, "local");
  const remainingMeals = await listMealsByDateRange(db, "2026-08-18", "2026-08-18");
  assert.deepEqual(remainingMeals.map(({ id, accountId }) => ({ id, accountId })), [
    { id: "meal-2", accountId: "account-2" }
  ]);
  assert.equal((await listPendingOperations(db, "local")).length, 0);
  assert.ok((await listPendingOperations(db, "account-2")).length > 0);
  db.close();
});

test("cloud deletion archive keeps local edits non-queued until explicit reupload", async () => {
  const db = await freshDb();
  const accountId = "account-archive";
  const original = mealBundle();
  const owned = {
    meal: { ...original.meal, accountId },
    entries: original.entries.map((entry, sortOrder) => ({ ...entry, accountId, sortOrder })),
    milkFeed: { ...original.milkFeed, accountId }
  };
  await saveMealBundle(db, owned);

  await suspendAccountSyncAfterCloudDelete(db, accountId);
  assert.equal(await getAccountSyncMode(db, accountId), ACCOUNT_SYNC_MODE.LOCAL_ARCHIVE_UNCONFIRMED);
  assert.deepEqual(await listPendingOperations(db, accountId), []);

  await saveMealBundle(db, {
    ...owned,
    meal: { ...owned.meal, title: "本机保留南瓜" },
    entries: owned.entries.map((entry) => ({ ...entry, amount: "3 小勺" }))
  });
  await setFoodFlags(db, "food-1", { needsObservation: true });
  assert.deepEqual(await listPendingOperations(db, accountId), []);

  const prepared = await prepareAccountForCloudReupload(db, accountId);
  assert.deepEqual(prepared, { foods: 1, meals: 1 });
  assert.equal(await getAccountSyncMode(db, accountId), ACCOUNT_SYNC_MODE.ENABLED);
  assert.deepEqual((await listPendingOperations(db, accountId)).map((operation) => operation.entityType), ["food", "meal"]);
  db.close();
});

test.after(async () => {
  await clearObservationDbForTest();
});
