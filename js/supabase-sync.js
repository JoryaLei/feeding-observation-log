import {
  acknowledgeOperation,
  claimLocalDataForAccount,
  listMealConflicts,
  listPendingOperations,
  reconcileRemoteChanges,
  resolveStoredMealConflict,
  saveMealConflict
} from "./local-db.js";
import { canSwitchAccount, normalizeSyncResponse } from "./sync-queue.js";

const SUPABASE_ESM_URL = "https://esm.sh/@supabase/supabase-js@2.49.1";
const DEFAULT_RETRY_DELAYS = [1000, 5000, 30000];

function configured(config) {
  return Boolean(String(config?.SUPABASE_URL ?? "").trim() && String(config?.SUPABASE_ANON_KEY ?? "").trim());
}

function remoteMealBundle(remote) {
  if (!remote?.id) return null;
  const { entries = [], milkFeed = null, ...meal } = remote;
  return { meal, entries, milkFeed };
}

function toErrorMessage(error) {
  return error?.message ?? String(error ?? "Sync failed");
}

export function createSyncService({
  db,
  client = null,
  accountId = null,
  onStateChange = () => {},
  onDataChange = () => {},
  runtimeConfig = globalThis.window?.FEEDING_RUNTIME_CONFIG ?? globalThis.FEEDING_RUNTIME_CONFIG ?? {},
  importClient = (url) => import(url),
  retryDelays = DEFAULT_RETRY_DELAYS
} = {}) {
  if (!db) throw new Error("An observation database is required");

  let supabase = client;
  let activeAccountId = accountId;
  let activeEmail = null;
  let pendingSessionAccountId = null;
  let status = configured(runtimeConfig) || client ? "pending" : "local_only";
  let detail = null;
  let retryAttempt = 0;
  let retryTimer = null;
  let authSubscription = null;
  let syncInFlight = null;

  function currentState() {
    return {
      status,
      accountId: activeAccountId,
      ...(activeEmail ? { email: activeEmail } : {}),
      ...(pendingSessionAccountId ? { pendingSessionSwitch: true } : {}),
      ...detail
    };
  }

  function emit(nextStatus, nextDetail = null) {
    status = nextStatus;
    detail = nextDetail;
    const state = currentState();
    onStateChange(state);
    return state;
  }

  function clearRetry() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function scheduleRetry(error) {
    const delay = retryDelays[retryAttempt];
    if (delay == null) return emit("failed", { error: toErrorMessage(error), canRetry: true });
    retryAttempt += 1;
    const result = emit("failed", { error: toErrorMessage(error), retryInMs: delay, canRetry: true });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      syncNow().catch(() => {});
    }, delay);
    retryTimer.unref?.();
    return result;
  }

  async function ensureClient() {
    if (supabase) return supabase;
    if (!configured(runtimeConfig)) {
      emit("local_only");
      return null;
    }
    try {
      const module = await importClient(SUPABASE_ESM_URL);
      supabase = module.createClient(runtimeConfig.SUPABASE_URL, runtimeConfig.SUPABASE_ANON_KEY);
      return supabase;
    } catch (error) {
      emit("failed", { error: toErrorMessage(error), canRetry: true });
      return null;
    }
  }

  async function applyAccount(nextAccountId) {
    if (!nextAccountId) {
      if (activeAccountId) {
        const pendingOperations = await listPendingOperations(db, activeAccountId);
        if (pendingOperations.length > 0) {
          emit("pending", { reason: "pending_operations", canRetry: true });
          return { allowed: false, reason: "pending_operations" };
        }
      }
      activeAccountId = null;
      return emit(configured(runtimeConfig) || supabase ? "pending" : "local_only", { reason: "sign_in_required" });
    }
    if (activeAccountId === nextAccountId) return { allowed: true, unchanged: true };
    const pendingOperations = activeAccountId ? await listPendingOperations(db, activeAccountId) : [];
    const switchResult = canSwitchAccount({ activeAccountId, nextAccountId, pendingOperations });
    if (!switchResult.allowed) {
      emit("pending", { reason: switchResult.reason, canRetry: true });
      return switchResult;
    }
    if (!activeAccountId) {
      const claimResult = await claimLocalDataForAccount(db, nextAccountId);
      if (claimResult.reason === "target_has_data") {
        emit("pending", { reason: "local_data_conflict", canRetry: true });
        return { allowed: false, reason: "local_data_conflict" };
      }
    }
    activeAccountId = nextAccountId;
    emit("pending", { reason: "ready_to_sync" });
    return { allowed: true };
  }

  async function applyAuthenticatedSession(session) {
    const nextAccountId = session?.user?.id ?? null;
    if (!nextAccountId) {
      const result = await applyAccount(null);
      if (!activeAccountId) {
        activeEmail = null;
        pendingSessionAccountId = null;
        emit(status, detail);
      }
      return result;
    }

    const result = await applyAccount(nextAccountId);
    if (!result?.allowed) {
      pendingSessionAccountId = nextAccountId;
      emit("pending", { reason: result?.reason ?? "session_account_mismatch", canRetry: true });
      return result;
    }

    const clearedPendingSessionSwitch = pendingSessionAccountId !== null;
    pendingSessionAccountId = null;
    const nextEmail = session?.user?.email ?? null;
    const emailChanged = activeEmail !== nextEmail;
    activeEmail = nextEmail;
    if (clearedPendingSessionSwitch || emailChanged) {
      emit(status, detail);
    }
    return result;
  }

  async function initialize() {
    const activeClient = await ensureClient();
    if (!activeClient) return { status, accountId: activeAccountId };
    const { data, error } = await activeClient.auth.getSession();
    if (error) return scheduleRetry(error);
    const accountResult = await applyAuthenticatedSession(data?.session ?? null);
    authSubscription?.unsubscribe?.();
    const registration = activeClient.auth.onAuthStateChange((_event, session) => {
      applyAuthenticatedSession(session)
        .then((result) => result?.allowed && !result.unchanged ? syncNow() : result)
        .catch((error) => emit("failed", { error: toErrorMessage(error), canRetry: true }));
    });
    authSubscription = registration?.data?.subscription ?? registration?.subscription ?? null;
    if (accountResult?.allowed && !accountResult.unchanged) return syncNow();
    return { status, accountId: activeAccountId };
  }

  async function runOperation(operation) {
    if (operation.entityType === "meal") {
      const payload = operation.payload ?? {};
      return supabase.rpc("apply_meal_sync", {
        p_meal: payload.meal,
        p_entries: payload.entries ?? [],
        p_milk_feed: payload.milkFeed ?? null,
        p_expected_version: operation.expectedVersion
      });
    }
    if (operation.entityType === "food") {
      return supabase.rpc("apply_food_sync", {
        p_food: operation.payload,
        p_expected_version: operation.expectedVersion
      });
    }
    throw new Error(`Unsupported sync entity type: ${operation.entityType}`);
  }

  async function performSyncNow() {
    clearRetry();
    const activeClient = await ensureClient();
    if (!activeClient) return { status, accountId: activeAccountId };
    const { data: sessionData, error: sessionError } = await activeClient.auth.getSession();
    if (sessionError) return scheduleRetry(sessionError);
    const session = sessionData?.session ?? null;
    const sessionAccountId = session?.user?.id ?? null;
    const accountResult = await applyAuthenticatedSession(session);
    if (!sessionAccountId || !accountResult?.allowed || !activeAccountId) return currentState();
    if (sessionAccountId !== activeAccountId) return emit("pending", { reason: "session_account_mismatch", canRetry: true });

    emit("syncing");
    const operations = await listPendingOperations(db, activeAccountId);
    for (const operation of operations) {
      let response;
      try {
        response = await runOperation(operation);
      } catch (error) {
        return scheduleRetry(error);
      }
      if (response?.error) return scheduleRetry(response.error);

      const normalized = normalizeSyncResponse(response?.data);
      if (normalized.kind === "applied") {
        await acknowledgeOperation(db, operation, normalized.version);
        continue;
      }
      if (normalized.kind === "conflict") {
        const remote = remoteMealBundle(normalized.remote);
        if (operation.entityType !== "meal" || !remote) {
          return scheduleRetry(new Error("The remote conflict does not include a meal snapshot"));
        }
        await saveMealConflict(db, operation, remote);
        onDataChange();
        return emit("conflict", { conflictMealId: operation.entityId, canRetry: true });
      }
      return scheduleRetry(new Error(normalized.error));
    }

    let pull;
    try {
      pull = await activeClient.rpc("pull_all_changes");
    } catch (error) {
      return scheduleRetry(error);
    }
    if (pull?.error) return scheduleRetry(pull.error);
    if (!pull?.data || typeof pull.data !== "object") return scheduleRetry(new Error("Invalid pull response"));

    await reconcileRemoteChanges(db, activeAccountId, pull.data);
    retryAttempt = 0;
    onDataChange();
    return emit("synced");
  }

  function syncNow() {
    if (syncInFlight) return syncInFlight;
    syncInFlight = performSyncNow().finally(() => {
      syncInFlight = null;
    });
    return syncInFlight;
  }

  async function signInWithEmail(email) {
    const activeClient = await ensureClient();
    if (!activeClient) throw new Error("Cloud sync is not configured");
    const { data, error } = await activeClient.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: globalThis.location?.origin }
    });
    if (error) throw error;
    emit("pending", { reason: "magic_link_sent" });
    return data;
  }

  async function resumeAuthenticatedSession() {
    const activeClient = await ensureClient();
    if (!activeClient) return { status, accountId: activeAccountId };
    const { data, error } = await activeClient.auth.getSession();
    if (error) return scheduleRetry(error);
    const accountResult = await applyAuthenticatedSession(data?.session ?? null);
    if (accountResult?.allowed && !accountResult.unchanged) return syncNow();
    return currentState();
  }

  async function signOut() {
    const activeClient = await ensureClient();
    if (!activeClient) return emit("local_only");
    const pendingOperations = activeAccountId ? await listPendingOperations(db, activeAccountId) : [];
    if (pendingOperations.length > 0) return emit("pending", { reason: "pending_operations", canRetry: true });
    const { error } = await activeClient.auth.signOut();
    if (error) throw error;
    activeEmail = null;
    activeAccountId = null;
    return emit("pending", { reason: "sign_in_required" });
  }

  async function resolveMealConflict(id, choice) {
    if (!activeAccountId) return emit("pending", { reason: "sign_in_required" });
    await resolveStoredMealConflict(db, activeAccountId, id, choice);
    onDataChange();
    return syncNow();
  }

  async function deleteCloudData() {
    const activeClient = await ensureClient();
    if (!activeClient || !activeAccountId) return emit("pending", { reason: "sign_in_required" });
    const { data, error } = await activeClient.rpc("delete_my_cloud_data");
    if (error) return scheduleRetry(error);
    return data;
  }

  return {
    initialize,
    syncNow,
    retry: syncNow,
    signInWithEmail,
    resumeAuthenticatedSession,
    signOut,
    switchAccount: async (nextAccountId) => {
      const result = await applyAccount(nextAccountId);
      return result?.allowed && !result.unchanged ? syncNow() : result;
    },
    resolveMealConflict,
    deleteCloudData,
    deleteMyCloudData: deleteCloudData,
    listConflicts: () => activeAccountId ? listMealConflicts(db, activeAccountId) : Promise.resolve([]),
    isConfigured: () => configured(runtimeConfig) || Boolean(supabase),
    getState: currentState,
    dispose() {
      clearRetry();
      authSubscription?.unsubscribe?.();
      authSubscription = null;
    }
  };
}
