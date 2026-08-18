function sameEntity(left, right) {
  return left.accountId === right.accountId
    && left.entityType === right.entityType
    && left.entityId === right.entityId;
}

function withNewestPayload(existing, operation, kind = existing.kind) {
  const merged = {
    ...existing,
    ...operation,
    id: existing.id,
    kind,
    payload: operation.payload ?? existing.payload
  };
  if (Object.hasOwn(existing, "createdAt")) merged.createdAt = existing.createdAt;
  return merged;
}

export function enqueueOperation(queue, operation) {
  const operations = Array.isArray(queue) ? queue.slice() : [];
  const index = operations.findIndex((pending) => sameEntity(pending, operation));
  if (index === -1) return [...operations, { ...operation }];

  const existing = operations[index];
  if (existing.kind === "create" && operation.kind === "delete") {
    return operations.filter((_, pendingIndex) => pendingIndex !== index);
  }
  if (existing.kind === "create" && operation.kind === "update") {
    operations[index] = withNewestPayload(existing, operation, "create");
    return operations;
  }
  if (operation.kind === "delete") {
    operations[index] = withNewestPayload(existing, operation, "delete");
    return operations;
  }
  if (existing.kind === "delete" && operation.kind === "create") {
    operations[index] = withNewestPayload(existing, operation, "update");
    return operations;
  }

  operations[index] = withNewestPayload(existing, operation);
  return operations;
}

export function mergeRemoteMeal(localMeal, remoteMeal) {
  if (!localMeal) return { kind: "remote", meal: remoteMeal };
  if (!remoteMeal) return { kind: "local", meal: localMeal };
  if (localMeal.version === remoteMeal.version) return { kind: "ignored", meal: localMeal };
  return { kind: "conflict", localMeal, remoteMeal };
}

export function canSwitchAccount({ activeAccountId, nextAccountId, pendingOperations }) {
  if (activeAccountId === nextAccountId) return { allowed: true };
  const hasPendingOperations = (pendingOperations ?? []).some((operation) => operation.accountId === activeAccountId);
  return hasPendingOperations
    ? { allowed: false, reason: "pending_operations" }
    : { allowed: true };
}

export function normalizeSyncResponse(response) {
  if (response?.status === "applied") {
    return { kind: "applied", version: response.version };
  }
  if (response?.status === "conflict") {
    return { kind: "conflict", remote: response.remote ?? null };
  }
  return { kind: "error", error: response?.error ?? "invalid_response" };
}
