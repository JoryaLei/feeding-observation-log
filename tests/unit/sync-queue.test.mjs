import test from "node:test";
import assert from "node:assert/strict";
import {
  enqueueOperation,
  mergeRemoteMeal,
  canSwitchAccount,
  normalizeSyncResponse
} from "../../js/sync-queue.js";

const accountId = "account-1";
const create = { id: "op-1", accountId, entityType: "meal", entityId: "meal-1", kind: "create", payload: { title: "南瓜" } };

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
