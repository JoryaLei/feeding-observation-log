# Magic Link Redirect Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Magic Link authentication return to the deployed feeding observation app instead of the GitHub Enterprise root page.

**Architecture:** `createSyncService` will derive an authentication redirect URL from the current browser location, retaining the pathname while removing transient query and hash state. `signInWithEmail` passes that URL to Supabase, and a focused unit test records the provider call for a Pages deployment path.

**Tech Stack:** Browser ES modules, Supabase JavaScript client, Node test runner, fake IndexedDB.

## Global Constraints

- The deployed app URL is `https://newgh.smartx.com/pages/zhuoya-lei/feeding-observation-log/`.
- The redirect URL must preserve the application pathname and omit query parameters and hash fragments.
- Keep `http://127.0.0.1:4173` usable for local development.
- Do not use or expose a Supabase service-role key.

---

### Task 1: Preserve the application path in Magic Link redirects

**Files:**
- Modify: `js/supabase-sync.js:14-45,289-299`
- Modify: `tests/unit/sync-queue.test.mjs:20-49, after existing sync service tests`

**Interfaces:**
- Consumes: `globalThis.location`, whose `href` is the active app URL.
- Produces: `createSyncService(...).signInWithEmail(email)`, which invokes `client.auth.signInWithOtp` with `options.emailRedirectTo` equal to the canonical app URL.

- [ ] **Step 1: Write the failing redirect test**

Add a client helper that records `signInWithOtp` arguments, then add this test:

```js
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
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run:

```bash
pnpm test:unit --test-name-pattern "Magic Link keeps"
```

Expected: FAIL because `createSyncService` does not yet accept an injected location and `signInWithEmail` only uses `location.origin`.

- [ ] **Step 3: Add a canonical redirect helper and dependency injection**

In `js/supabase-sync.js`, add `location = globalThis.location` to the `createSyncService` options. Add a small helper that clones `location.href`, clears `search` and `hash`, and returns the resulting string. Use it in `signInWithEmail`:

```js
function magicLinkRedirectUrl(location) {
  const url = new URL(location?.href ?? location?.origin ?? "");
  url.search = "";
  url.hash = "";
  return url.toString();
}
```

```js
options: { emailRedirectTo: magicLinkRedirectUrl(location) }
```

- [ ] **Step 4: Run the focused test and full unit suite**

Run:

```bash
pnpm test:unit --test-name-pattern "Magic Link keeps"
pnpm test:unit
git diff --check
```

Expected: The focused redirect test and all unit tests pass, with no whitespace errors.

- [ ] **Step 5: Commit and publish**

```bash
git add js/supabase-sync.js tests/unit/sync-queue.test.mjs docs/superpowers/plans/2026-08-24-magic-link-redirect-implementation.md
git commit -m "fix: preserve app path in magic links"
GIT_SSH_COMMAND='ssh -i /Users/lyy/.ssh/feeding-observation-log-deploy -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new' git push origin HEAD:main
```

- [ ] **Step 6: Verify the public sign-in flow**

Open the published app settings and submit the sign-in form only with a test email authorized by the user. Confirm the `redirect_to` parameter begins with `https://newgh.smartx.com/pages/zhuoya-lei/feeding-observation-log/` and has no query or hash.
