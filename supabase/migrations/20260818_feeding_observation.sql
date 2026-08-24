create table public.foods (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  normalized_name text not null check (length(btrim(normalized_name)) > 0),
  is_new boolean not null default true,
  observe_individually boolean not null default true,
  needs_observation boolean not null default false,
  is_stable boolean not null default false,
  nutrition_tags text[] not null default '{}' check (
    nutrition_tags <@ array['碳水', '脂肪', '动物蛋白', '植物蛋白', '膳食纤维', '调味料']::text[]
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1 check (version > 0),
  deleted_at timestamptz,
  constraint foods_id_user_id_key unique (id, user_id)
);

alter table public.foods
  add constraint foods_user_normalized_name_key unique (user_id, normalized_name);

create table public.meals (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  meal_date date not null,
  meal_time time without time zone not null,
  title text not null default '',
  notes text not null default '',
  source_meal_id uuid,
  source_version bigint check (source_version is null or source_version > 0),
  remote_version bigint check (remote_version is null or remote_version > 0),
  conflict_with uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1 check (version > 0),
  deleted_at timestamptz,
  constraint meals_id_user_id_key unique (id, user_id)
);

create table public.food_entries (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  meal_id uuid not null,
  food_id uuid not null,
  food_name text not null check (length(btrim(food_name)) > 0),
  amount text not null check (length(btrim(amount)) > 0),
  form text not null default '',
  method text not null default '',
  preference text not null default '',
  is_smooth boolean,
  feeding_ease text not null default '顺利' check (feeding_ease in ('顺利', '不太顺利', '很不顺利')),
  is_new_suggestion boolean not null default false,
  observe_individually boolean not null default false,
  notes text not null default '',
  position integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1 check (version > 0),
  deleted_at timestamptz,
  constraint food_entries_id_user_id_key unique (id, user_id),
  constraint food_entries_meal_user_fkey
    foreign key (meal_id, user_id)
    references public.meals(id, user_id)
    on delete cascade,
  constraint food_entries_food_user_fkey
    foreign key (food_id, user_id)
    references public.foods(id, user_id)
    on delete cascade
);

create table public.milk_feeds (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  meal_id uuid not null,
  feed_time time without time zone not null,
  offered_ml numeric(8, 2) not null default 0,
  consumed_ml numeric(8, 2) not null default 0,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1 check (version > 0),
  deleted_at timestamptz,
  constraint milk_feeds_id_user_id_key unique (id, user_id),
  constraint milk_feeds_meal_user_fkey
    foreign key (meal_id, user_id)
    references public.meals(id, user_id)
    on delete cascade
);

alter table public.milk_feeds
  add constraint milk_feeds_nonnegative
  check (
    offered_ml not in ('Infinity'::numeric, '-Infinity'::numeric, 'NaN'::numeric)
    and consumed_ml not in ('Infinity'::numeric, '-Infinity'::numeric, 'NaN'::numeric)
    and offered_ml >= 0
    and consumed_ml >= 0
    and consumed_ml <= offered_ml
  );

create index meals_user_date_idx on public.meals (user_id, meal_date, meal_time);
create index food_entries_user_food_idx on public.food_entries (user_id, food_id);
create index food_entries_meal_idx on public.food_entries (meal_id);
create index milk_feeds_meal_idx on public.milk_feeds (meal_id);
create index foods_user_id_idx on public.foods (user_id);
create index meals_user_updated_idx on public.meals (user_id, updated_at, id);
create index food_entries_user_updated_idx on public.food_entries (user_id, updated_at, id);
create index milk_feeds_user_updated_idx on public.milk_feeds (user_id, updated_at, id);
create index foods_user_updated_idx on public.foods (user_id, updated_at, id);
create unique index milk_feeds_one_active_per_meal_idx
  on public.milk_feeds (meal_id)
  where deleted_at is null;

alter table public.foods enable row level security;
alter table public.foods force row level security;
alter table public.meals enable row level security;
alter table public.meals force row level security;
alter table public.food_entries enable row level security;
alter table public.food_entries force row level security;
alter table public.milk_feeds enable row level security;
alter table public.milk_feeds force row level security;

create policy "foods are private to their owner" on public.foods
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "meals are private to their owner" on public.meals
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "food entries are private to their owner" on public.food_entries
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "milk feeds are private to their owner" on public.milk_feeds
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.foods, public.meals, public.food_entries, public.milk_feeds from anon;
revoke all on public.foods, public.meals, public.food_entries, public.milk_feeds from authenticated;
grant select on public.foods, public.meals, public.food_entries, public.milk_feeds to authenticated;

create or replace function public.apply_meal_sync(
  p_meal jsonb,
  p_entries jsonb,
  p_milk_feed jsonb,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_meal_id uuid;
  v_version bigint;
  v_deleted_at timestamptz;
  v_now timestamptz := now();
  v_entry jsonb;
  v_entry_id uuid;
  v_food_id uuid;
  v_milk_id uuid;
  v_affected integer;
  v_remote jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_expected_version is null or p_expected_version < 0 then
    raise exception 'Expected version must be a nonnegative integer' using errcode = '22023';
  end if;
  if p_meal is null or jsonb_typeof(p_meal) <> 'object' or nullif(p_meal ->> 'id', '') is null then
    raise exception 'A meal object with an id is required' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_entries, '[]'::jsonb)) <> 'array' then
    raise exception 'Entries must be an array' using errcode = '22023';
  end if;
  if p_milk_feed is not null and p_milk_feed <> 'null'::jsonb and jsonb_typeof(p_milk_feed) <> 'object' then
    raise exception 'Milk feed must be an object or null' using errcode = '22023';
  end if;

  v_meal_id := (p_meal ->> 'id')::uuid;

  if p_expected_version = 0 then
    insert into public.meals (
      id, user_id, meal_date, meal_time, title, notes,
      source_meal_id, source_version, remote_version, conflict_with, deleted_at
    )
    values (
      v_meal_id,
      v_user_id,
      (p_meal ->> 'date')::date,
      (p_meal ->> 'mealTime')::time,
      coalesce(p_meal ->> 'title', ''),
      coalesce(p_meal ->> 'notes', ''),
      nullif(p_meal ->> 'sourceMealId', '')::uuid,
      nullif(p_meal ->> 'sourceVersion', '')::bigint,
      nullif(p_meal ->> 'remoteVersion', '')::bigint,
      nullif(p_meal ->> 'conflictWith', '')::uuid,
      nullif(p_meal ->> 'deletedAt', '')::timestamptz
    )
    on conflict (id) do nothing
    returning version, deleted_at into v_version, v_deleted_at;
  else
    update public.meals
    set
      meal_date = coalesce(nullif(p_meal ->> 'date', '')::date, meal_date),
      meal_time = coalesce(nullif(p_meal ->> 'mealTime', '')::time, meal_time),
      title = coalesce(p_meal ->> 'title', title),
      notes = coalesce(p_meal ->> 'notes', notes),
      source_meal_id = case when p_meal ? 'sourceMealId' then nullif(p_meal ->> 'sourceMealId', '')::uuid else source_meal_id end,
      source_version = case when p_meal ? 'sourceVersion' then nullif(p_meal ->> 'sourceVersion', '')::bigint else source_version end,
      remote_version = case when p_meal ? 'remoteVersion' then nullif(p_meal ->> 'remoteVersion', '')::bigint else remote_version end,
      conflict_with = case when p_meal ? 'conflictWith' then nullif(p_meal ->> 'conflictWith', '')::uuid else conflict_with end,
      deleted_at = case when p_meal ? 'deletedAt' then nullif(p_meal ->> 'deletedAt', '')::timestamptz else deleted_at end,
      updated_at = v_now,
      version = version + 1
    where id = v_meal_id
      and user_id = v_user_id
      and version = p_expected_version
    returning version, deleted_at into v_version, v_deleted_at;
  end if;

  if v_version is null then
    select jsonb_build_object(
      'id', m.id,
      'accountId', m.user_id,
      'date', m.meal_date,
      'mealTime', to_char(m.meal_time, 'HH24:MI'),
      'title', m.title,
      'notes', m.notes,
      'sourceMealId', m.source_meal_id,
      'sourceVersion', m.source_version,
      'remoteVersion', m.remote_version,
      'conflictWith', m.conflict_with,
      'createdAt', m.created_at,
      'updatedAt', m.updated_at,
      'version', m.version,
      'deletedAt', m.deleted_at,
      'entries', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', e.id,
          'accountId', e.user_id,
          'mealId', e.meal_id,
          'foodId', e.food_id,
          'foodName', e.food_name,
          'amount', e.amount,
          'form', e.form,
          'method', e.method,
          'preference', e.preference,
          'isSmooth', e.is_smooth,
          'feedingEase', e.feeding_ease,
          'isNewSuggestion', e.is_new_suggestion,
          'observeIndividually', e.observe_individually,
          'notes', e.notes,
          'sortOrder', e.position,
          'createdAt', e.created_at,
          'updatedAt', e.updated_at,
          'version', e.version,
          'deletedAt', e.deleted_at
        ) order by e.position, e.id)
        from public.food_entries e
        where e.meal_id = m.id and e.user_id = v_user_id and e.deleted_at is null
      ), '[]'::jsonb),
      'milkFeed', (
        select jsonb_build_object(
          'id', f.id,
          'accountId', f.user_id,
          'mealId', f.meal_id,
          'feedTime', to_char(f.feed_time, 'HH24:MI'),
          'offeredMl', f.offered_ml,
          'consumedMl', f.consumed_ml,
          'notes', f.notes,
          'createdAt', f.created_at,
          'updatedAt', f.updated_at,
          'version', f.version,
          'deletedAt', f.deleted_at
        )
        from public.milk_feeds f
        where f.meal_id = m.id and f.user_id = v_user_id and f.deleted_at is null
        order by f.updated_at desc, f.id
        limit 1
      )
    ) into v_remote
    from public.meals m
    where m.id = v_meal_id and m.user_id = v_user_id;

    return jsonb_build_object('status', 'conflict', 'remote', v_remote);
  end if;

  if v_deleted_at is not null then
    update public.food_entries
    set deleted_at = v_deleted_at, updated_at = v_now, version = version + 1
    where meal_id = v_meal_id and user_id = v_user_id and deleted_at is null;

    update public.milk_feeds
    set deleted_at = v_deleted_at, updated_at = v_now, version = version + 1
    where meal_id = v_meal_id and user_id = v_user_id and deleted_at is null;
  else
    update public.food_entries e
    set deleted_at = v_now, updated_at = v_now, version = e.version + 1
    where e.meal_id = v_meal_id
      and e.user_id = v_user_id
      and e.deleted_at is null
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) incoming
        where incoming ->> 'id' = e.id::text
      );

    for v_entry in
      select value
      from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) with ordinality as item(value, ordinal)
      order by ordinal
    loop
      if nullif(v_entry ->> 'id', '') is null or nullif(v_entry ->> 'foodId', '') is null then
        raise exception 'Each entry requires an id and foodId' using errcode = '22023';
      end if;
      v_entry_id := (v_entry ->> 'id')::uuid;
      v_food_id := (v_entry ->> 'foodId')::uuid;

      update public.food_entries
      set
        food_id = v_food_id,
        food_name = coalesce(v_entry ->> 'foodName', food_name),
        amount = coalesce(v_entry ->> 'amount', amount),
        form = coalesce(v_entry ->> 'form', form),
        method = coalesce(v_entry ->> 'method', method),
        preference = coalesce(v_entry ->> 'preference', preference),
        is_smooth = case when v_entry ? 'isSmooth' then (v_entry ->> 'isSmooth')::boolean else is_smooth end,
        feeding_ease = coalesce(v_entry ->> 'feedingEase', case when (v_entry ->> 'isSmooth')::boolean = false then '不太顺利' else feeding_ease end),
        is_new_suggestion = coalesce((v_entry ->> 'isNewSuggestion')::boolean, is_new_suggestion),
        observe_individually = coalesce((v_entry ->> 'observeIndividually')::boolean, observe_individually),
        notes = coalesce(v_entry ->> 'notes', notes),
        position = coalesce(nullif(coalesce(v_entry ->> 'sortOrder', v_entry ->> 'position'), '')::integer, position),
        deleted_at = null,
        updated_at = v_now,
        version = version + 1
      where id = v_entry_id and user_id = v_user_id and meal_id = v_meal_id;

      get diagnostics v_affected = row_count;
      if v_affected = 0 then
        insert into public.food_entries (
          id, user_id, meal_id, food_id, food_name, amount, form, method,
          preference, is_smooth, feeding_ease, is_new_suggestion, observe_individually, notes, position
        )
        values (
          v_entry_id,
          v_user_id,
          v_meal_id,
          v_food_id,
          v_entry ->> 'foodName',
          v_entry ->> 'amount',
          coalesce(v_entry ->> 'form', ''),
          coalesce(v_entry ->> 'method', ''),
          coalesce(v_entry ->> 'preference', ''),
          (v_entry ->> 'isSmooth')::boolean,
          coalesce(v_entry ->> 'feedingEase', case when (v_entry ->> 'isSmooth')::boolean = false then '不太顺利' else '顺利' end),
          coalesce((v_entry ->> 'isNewSuggestion')::boolean, false),
          coalesce((v_entry ->> 'observeIndividually')::boolean, false),
          coalesce(v_entry ->> 'notes', ''),
          coalesce(nullif(coalesce(v_entry ->> 'sortOrder', v_entry ->> 'position'), '')::integer, 0)
        )
        on conflict (id) do nothing;

        get diagnostics v_affected = row_count;
        if v_affected = 0 then
          raise exception 'Entry id is already bound to another record' using errcode = '23505';
        end if;
      end if;
    end loop;

    if p_milk_feed is null or p_milk_feed = 'null'::jsonb then
      update public.milk_feeds
      set deleted_at = v_now, updated_at = v_now, version = version + 1
      where meal_id = v_meal_id and user_id = v_user_id and deleted_at is null;
    else
      if nullif(p_milk_feed ->> 'id', '') is null then
        raise exception 'Milk feed requires an id' using errcode = '22023';
      end if;
      v_milk_id := (p_milk_feed ->> 'id')::uuid;

      update public.milk_feeds
      set deleted_at = v_now, updated_at = v_now, version = version + 1
      where meal_id = v_meal_id
        and user_id = v_user_id
        and id <> v_milk_id
        and deleted_at is null;

      update public.milk_feeds
      set
        feed_time = coalesce(nullif(p_milk_feed ->> 'feedTime', '')::time, feed_time),
        offered_ml = coalesce(nullif(p_milk_feed ->> 'offeredMl', '')::numeric, offered_ml),
        consumed_ml = coalesce(nullif(p_milk_feed ->> 'consumedMl', '')::numeric, consumed_ml),
        notes = coalesce(p_milk_feed ->> 'notes', notes),
        deleted_at = null,
        updated_at = v_now,
        version = version + 1
      where id = v_milk_id and user_id = v_user_id and meal_id = v_meal_id;

      get diagnostics v_affected = row_count;
      if v_affected = 0 then
        insert into public.milk_feeds (
          id, user_id, meal_id, feed_time, offered_ml, consumed_ml, notes
        )
        values (
          v_milk_id,
          v_user_id,
          v_meal_id,
          (p_milk_feed ->> 'feedTime')::time,
          coalesce(nullif(p_milk_feed ->> 'offeredMl', '')::numeric, 0),
          coalesce(nullif(p_milk_feed ->> 'consumedMl', '')::numeric, 0),
          coalesce(p_milk_feed ->> 'notes', '')
        )
        on conflict (id) do nothing;

        get diagnostics v_affected = row_count;
        if v_affected = 0 then
          raise exception 'Milk feed id is already bound to another record' using errcode = '23505';
        end if;
      end if;
    end if;
  end if;

  return jsonb_build_object('status', 'applied', 'version', v_version);
end;
$$;

create or replace function public.apply_food_sync(
  p_food jsonb,
  p_expected_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_food_id uuid;
  v_version bigint;
  v_remote jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_expected_version is null or p_expected_version < 0 then
    raise exception 'Expected version must be a nonnegative integer' using errcode = '22023';
  end if;
  if p_food is null or jsonb_typeof(p_food) <> 'object' or nullif(p_food ->> 'id', '') is null then
    raise exception 'A food object with an id is required' using errcode = '22023';
  end if;

  v_food_id := (p_food ->> 'id')::uuid;

  if p_expected_version = 0 then
    insert into public.foods (
      id, user_id, name, normalized_name, is_new, observe_individually,
      needs_observation, is_stable, nutrition_tags, deleted_at
    )
    values (
      v_food_id,
      v_user_id,
      p_food ->> 'name',
      p_food ->> 'normalizedName',
      coalesce((p_food ->> 'isNew')::boolean, true),
      coalesce((p_food ->> 'observeIndividually')::boolean, true),
      coalesce((p_food ->> 'needsObservation')::boolean, false),
      coalesce((p_food ->> 'isStable')::boolean, false),
      case when jsonb_typeof(p_food -> 'nutritionTags') = 'array'
        then array(select jsonb_array_elements_text(p_food -> 'nutritionTags'))
        else '{}'::text[] end,
      nullif(p_food ->> 'deletedAt', '')::timestamptz
    )
    on conflict (id) do nothing
    returning version into v_version;
  else
    update public.foods
    set
      name = coalesce(p_food ->> 'name', name),
      normalized_name = coalesce(p_food ->> 'normalizedName', normalized_name),
      is_new = coalesce((p_food ->> 'isNew')::boolean, is_new),
      observe_individually = coalesce((p_food ->> 'observeIndividually')::boolean, observe_individually),
      needs_observation = coalesce((p_food ->> 'needsObservation')::boolean, needs_observation),
      is_stable = coalesce((p_food ->> 'isStable')::boolean, is_stable),
      nutrition_tags = case when p_food ? 'nutritionTags' and jsonb_typeof(p_food -> 'nutritionTags') = 'array'
        then array(select jsonb_array_elements_text(p_food -> 'nutritionTags'))
        else nutrition_tags end,
      deleted_at = case when p_food ? 'deletedAt' then nullif(p_food ->> 'deletedAt', '')::timestamptz else deleted_at end,
      updated_at = now(),
      version = version + 1
    where id = v_food_id
      and user_id = v_user_id
      and version = p_expected_version
    returning version into v_version;
  end if;

  if v_version is null then
    select jsonb_build_object(
      'id', f.id,
      'accountId', f.user_id,
      'name', f.name,
      'normalizedName', f.normalized_name,
      'isNew', f.is_new,
      'observeIndividually', f.observe_individually,
      'needsObservation', f.needs_observation,
      'isStable', f.is_stable,
      'nutritionTags', f.nutrition_tags,
      'createdAt', f.created_at,
      'updatedAt', f.updated_at,
      'version', f.version,
      'deletedAt', f.deleted_at
    ) into v_remote
    from public.foods f
    where f.id = v_food_id and f.user_id = v_user_id;

    return jsonb_build_object('status', 'conflict', 'remote', v_remote);
  end if;

  return jsonb_build_object('status', 'applied', 'version', v_version);
end;
$$;

create or replace function public.pull_all_changes()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  return jsonb_build_object(
    'meals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'accountId', m.user_id, 'date', m.meal_date,
        'mealTime', to_char(m.meal_time, 'HH24:MI'), 'title', m.title, 'notes', m.notes,
        'sourceMealId', m.source_meal_id, 'sourceVersion', m.source_version,
        'remoteVersion', m.remote_version, 'conflictWith', m.conflict_with,
        'createdAt', m.created_at, 'updatedAt', m.updated_at,
        'version', m.version, 'deletedAt', m.deleted_at
      ) order by m.updated_at, m.id)
      from public.meals m
      where m.user_id = v_user_id
    ), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'accountId', e.user_id, 'mealId', e.meal_id, 'foodId', e.food_id,
        'foodName', e.food_name, 'amount', e.amount, 'form', e.form, 'method', e.method,
        'preference', e.preference, 'isSmooth', e.is_smooth,
        'feedingEase', e.feeding_ease,
        'isNewSuggestion', e.is_new_suggestion, 'observeIndividually', e.observe_individually,
        'notes', e.notes, 'sortOrder', e.position, 'createdAt', e.created_at,
        'updatedAt', e.updated_at, 'version', e.version, 'deletedAt', e.deleted_at
      ) order by e.updated_at, e.id)
      from public.food_entries e
      where e.user_id = v_user_id
    ), '[]'::jsonb),
    'milkFeeds', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', f.id, 'accountId', f.user_id, 'mealId', f.meal_id,
        'feedTime', to_char(f.feed_time, 'HH24:MI'), 'offeredMl', f.offered_ml,
        'consumedMl', f.consumed_ml, 'notes', f.notes, 'createdAt', f.created_at,
        'updatedAt', f.updated_at, 'version', f.version, 'deletedAt', f.deleted_at
      ) order by f.updated_at, f.id)
      from public.milk_feeds f
      where f.user_id = v_user_id
    ), '[]'::jsonb),
    'foods', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', f.id, 'accountId', f.user_id, 'name', f.name,
        'normalizedName', f.normalized_name, 'isNew', f.is_new,
        'observeIndividually', f.observe_individually,
        'needsObservation', f.needs_observation, 'isStable', f.is_stable,
        'nutritionTags', f.nutrition_tags,
        'createdAt', f.created_at, 'updatedAt', f.updated_at,
        'version', f.version, 'deletedAt', f.deleted_at
      ) order by f.updated_at, f.id)
      from public.foods f
      where f.user_id = v_user_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.delete_my_cloud_data(p_expected_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_meals_deleted bigint;
  v_foods_deleted bigint;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if v_user_id is distinct from p_expected_account_id then
    raise exception 'Authenticated account does not match the expected account' using errcode = '28000';
  end if;

  delete from public.meals where user_id = v_user_id;
  get diagnostics v_meals_deleted = row_count;

  delete from public.foods where user_id = v_user_id;
  get diagnostics v_foods_deleted = row_count;

  return jsonb_build_object(
    'status', 'deleted',
    'mealsDeleted', v_meals_deleted,
    'foodsDeleted', v_foods_deleted
  );
end;
$$;

revoke all on function public.apply_meal_sync(jsonb, jsonb, jsonb, bigint) from public, anon;
revoke all on function public.apply_food_sync(jsonb, bigint) from public, anon;
revoke all on function public.pull_all_changes() from public, anon;
revoke all on function public.delete_my_cloud_data(uuid) from public, anon;

grant execute on function public.apply_meal_sync(jsonb, jsonb, jsonb, bigint) to authenticated;
grant execute on function public.apply_food_sync(jsonb, bigint) to authenticated;
grant execute on function public.pull_all_changes() to authenticated;
grant execute on function public.delete_my_cloud_data(uuid) to authenticated;
