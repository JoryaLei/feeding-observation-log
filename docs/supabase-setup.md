# Supabase setup and account-isolation verification

This repository contains only the database contract and an intentionally blank browser configuration. Provisioning a real Supabase project, creating users, and entering credentials are operator actions. Never commit a project reference, JWT, password, or service-role key.

## Apply the migration

Run these commands from the repository root in the operator's terminal:

```sh
supabase login
supabase link --project-ref <project-ref>
supabase db push
supabase gen types typescript --linked > supabase/database.types.ts
```

Enter `<project-ref>` only in the operator terminal. Do not replace the placeholder in a committed file. Review the generated type diff before committing it; generation is a post-provisioning step and the generated file is not part of this migration commit.

In Supabase Dashboard, open **Authentication > Sign In / Providers > Email** and enable Email OTP / Magic Link. Under **Authentication > URL Configuration**, add both redirect URLs:

- `http://127.0.0.1:4173`
- the deployed production URL

## Deploy with GitHub Pages

The repository deploys from `main` through `.github/workflows/deploy-pages.yml`. The workflow publishes only the static application files and generates `runtime-config.js` during deployment, so no Supabase values are committed.

In the GitHub repository, first set **Settings > Pages > Build and deployment > Source** to **GitHub Actions**. Under **Settings > Secrets and variables > Actions**, configure:

- repository variable `SUPABASE_URL`: the project URL, such as `https://<project-ref>.supabase.co`;
- repository secret `SUPABASE_ANON_KEY`: the browser-public anon key from the Supabase project.

Do not enter a `service_role` key in GitHub or `runtime-config.js`. The deployed runtime is intentionally empty until both values are configured, so it remains local-only rather than attempting unsafe cloud writes.

After the first Pages deployment, copy its `https://<owner>.github.io/<repository>/` URL into Supabase **Authentication > URL Configuration > Redirect URLs**. Keep `http://127.0.0.1:4173` as the local development redirect URL.

## Verify the database contract

After `supabase db push`, run the following read-only checks in the Dashboard SQL editor:

```sql
select c.relname as tablename, c.relrowsecurity as rowsecurity,
       c.relforcerowsecurity as force_rowsecurity
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('foods', 'meals', 'food_entries', 'milk_feeds')
order by c.relname;

select tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('foods', 'meals', 'food_entries', 'milk_feeds')
order by tablename, policyname;

select table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee = 'authenticated'
  and table_name in ('foods', 'meals', 'food_entries', 'milk_feeds')
order by table_name, privilege_type;

select proname, prosecdef, proconfig, pg_get_function_identity_arguments(oid) as arguments
from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in ('apply_meal_sync', 'apply_food_sync', 'pull_all_changes', 'delete_my_cloud_data')
order by proname;
```

Expected results:

- all four `rowsecurity` and `force_rowsecurity` values are `true`;
- exactly one `authenticated` all-operations owner policy exists per table and no `anon` policy exists;
- `authenticated` has only `SELECT` on the four raw tables; it has no raw `INSERT`, `UPDATE`, or `DELETE` privilege;
- all four RPCs are security-definer functions and their `proconfig` includes `search_path=""`;
- `delete_my_cloud_data` takes one UUID argument, `p_expected_account_id`.

## Verify isolation with two real accounts

Create two real Email OTP / Magic Link users, account A and account B. Use the normal browser auth flow to obtain each account's session. Do not use a service-role key. In separate private browser profiles, keep each account signed in and run the following calls with that profile's Supabase client.

First, as account B, record `session.user.id` as `B_USER_ID` and create a food and meal with client-generated UUIDs:

```js
const B_FOOD_ID = crypto.randomUUID();
const B_MEAL_ID = crypto.randomUUID();
const B_ENTRY_ID = crypto.randomUUID();

await supabase.rpc("apply_food_sync", {
  p_food: {
    id: B_FOOD_ID,
    name: "隔离测试南瓜",
    normalizedName: "隔离测试南瓜",
    isNew: true,
    observeIndividually: true
  },
  p_expected_version: 0
});

await supabase.rpc("apply_meal_sync", {
  p_meal: {
    id: B_MEAL_ID,
    accountId: "ignored-by-server",
    date: "2026-08-18",
    mealTime: "09:10",
    title: "B 原始标题"
  },
  p_entries: [{
    id: B_ENTRY_ID,
    mealId: "ignored-by-server",
    accountId: "ignored-by-server",
    foodId: B_FOOD_ID,
    foodName: "隔离测试南瓜",
    amount: "1 小勺"
  }],
  p_milk_feed: null,
  p_expected_version: 0
});
```

Confirm both RPC responses are `{ status: "applied", version: 1 }`. Then, as account A, run every check below and save the response/status in the release evidence:

```js
// SELECT: RLS must hide B's row.
await supabase.from("meals").select("id,user_id,title,version").eq("id", B_MEAL_ID);
// Expected: data is [], with no B fields disclosed.

// INSERT: raw-table writes are not granted to browser clients.
await supabase.from("meals").insert({
  id: crypto.randomUUID(),
  user_id: B_USER_ID,
  meal_date: "2026-08-18",
  meal_time: "10:00",
  title: "forged owner"
});
// Expected: a permission error and no row created.

// UPDATE: raw-table writes are not granted to browser clients.
await supabase.from("meals").update({ title: "A attempted overwrite" }).eq("id", B_MEAL_ID).select();
// Expected: a permission error. Re-select as B and confirm title is still "B 原始标题".

// RPC: accountId is ignored and exact-version lookup remains account-scoped.
await supabase.rpc("apply_meal_sync", {
  p_meal: {
    id: B_MEAL_ID,
    accountId: B_USER_ID,
    date: "2026-08-18",
    mealTime: "09:10",
    title: "A attempted RPC overwrite"
  },
  p_entries: [],
  p_milk_feed: null,
  p_expected_version: 1
});
// Expected: { status: "conflict", remote: null }. Re-select as B and confirm no change.

// RPC + composite FK: A cannot attach B's food to a new A-owned meal.
await supabase.rpc("apply_meal_sync", {
  p_meal: {
    id: crypto.randomUUID(),
    date: "2026-08-18",
    mealTime: "10:30",
    title: "cross-account food attempt"
  },
  p_entries: [{
    id: crypto.randomUUID(),
    foodId: B_FOOD_ID,
    foodName: "隔离测试南瓜",
    amount: "1 小勺"
  }],
  p_milk_feed: null,
  p_expected_version: 0
});
// Expected: a foreign-key error and transaction rollback; no A meal is retained.

await supabase.rpc("pull_all_changes");
// Expected: the full A-owned state, including tombstones. Every returned accountId
// equals account A's session.user.id, and B_MEAL_ID is absent.
```

Finally, create one disposable A-owned meal, record account A's signed-in ID as `A_USER_ID`, then invoke the delete RPC as account A:

```js
const { data: { session }, error } = await supabase.auth.getSession();
if (error) throw error;
if (!session?.user) throw new Error("Sign in as account A before deleting cloud data");
const A_USER_ID = session.user.id;

await supabase.rpc("delete_my_cloud_data", {
  p_expected_account_id: A_USER_ID
});
```

Verify only A-owned rows and their cascaded children disappear. Re-select `B_MEAL_ID` as account B and confirm it still exists. Passing an ID that does not equal the signed-in account is rejected before deletion. Use only disposable, non-production data for this check; this delete RPC must never be tested against production data.

Record the project environment, migration version, both opaque test-account labels (not emails or tokens), each expected result, and the verifier/date. A live project and two accounts are external prerequisites; this repository cannot complete that verification by itself.
