import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migrationUrl = new URL("../../supabase/migrations/20260818_feeding_observation.sql", import.meta.url);
const sql = await readFile(migrationUrl, "utf8");
const pullStart = sql.indexOf("create or replace function public.pull_all_changes()");
const pullEnd = sql.indexOf("create or replace function public.delete_my_cloud_data(p_expected_account_id uuid)", pullStart);
const pullSql = sql.slice(pullStart, pullEnd);
const deleteStart = pullEnd;
const deleteEnd = sql.indexOf("revoke all on function public.apply_meal_sync", deleteStart);
const deleteSql = sql.slice(deleteStart, deleteEnd);

test("milk quantities reject non-finite and invalid ranges", () => {
  assert.match(sql, /check\s*\(\s*offered_ml not in \('Infinity'::numeric, '-Infinity'::numeric, 'NaN'::numeric\)\s*and\s*consumed_ml not in \('Infinity'::numeric, '-Infinity'::numeric, 'NaN'::numeric\)\s*and\s*offered_ml >= 0\s*and\s*consumed_ml >= 0\s*and\s*consumed_ml <= offered_ml\s*\)/s);
});

test("authenticated browser clients have read-only table grants", () => {
  assert.match(sql, /revoke all on public\.foods, public\.meals, public\.food_entries, public\.milk_feeds from authenticated;/);
  assert.match(sql, /grant select on public\.foods, public\.meals, public\.food_entries, public\.milk_feeds to authenticated;/);
  assert.doesNotMatch(sql, /grant\s+(?:[^;]*\b(?:insert|update|delete)\b[^;]*)\s+to authenticated;/i);
});

test("pull_all_changes returns full account state without a timestamp cursor", () => {
  assert.notEqual(pullStart, -1);
  assert.notEqual(pullEnd, -1);
  assert.match(sql, /grant execute on function public\.pull_all_changes\(\) to authenticated;/);
  assert.doesNotMatch(sql, /\bp_since\b|\bpull_changes\b/);
  assert.doesNotMatch(pullSql, /updated_at\s*>|deleted_at\s+is\s+null/);
  assert.match(pullSql, /where m\.user_id = v_user_id/);
  assert.match(pullSql, /where e\.user_id = v_user_id/);
  assert.equal(pullSql.match(/where f\.user_id = v_user_id/g)?.length, 2);
  assert.equal(sql.match(/grant execute on function public\.[^(]+\([^;]*\) to authenticated;/g)?.length, 4);
});

test("cloud deletion RPC binds deletion to the caller-confirmed account", () => {
  assert.notEqual(deleteStart, -1);
  assert.notEqual(deleteEnd, -1);
  assert.match(deleteSql, /create or replace function public\.delete_my_cloud_data\(p_expected_account_id uuid\)/);
  assert.match(deleteSql, /if v_user_id is null then\s+raise exception 'Authentication required'/s);
  assert.match(deleteSql, /if v_user_id is distinct from p_expected_account_id then\s+raise exception 'Authenticated account does not match the expected account'/s);
  assert.ok(deleteSql.indexOf("v_user_id is distinct from p_expected_account_id") < deleteSql.indexOf("delete from public.meals"));
  assert.match(sql, /revoke all on function public\.delete_my_cloud_data\(uuid\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.delete_my_cloud_data\(uuid\) to authenticated;/);
});

test("food entry order maps the local sortOrder field to SQL position", () => {
  assert.match(sql, /position = coalesce\(nullif\(coalesce\(v_entry ->> 'sortOrder', v_entry ->> 'position'\), ''\)::integer, position\)/);
  assert.equal(sql.match(/'sortOrder', e\.position/g)?.length, 2);
  assert.doesNotMatch(sql, /'position', e\.position/);
});

test("food and entry sync preserve tags and three-level feeding ease", () => {
  assert.match(sql, /nutrition_tags text\[\] not null default '\{\}'/);
  assert.match(sql, /feeding_ease text not null default '顺利'/);
  assert.match(sql, /'nutritionTags', f\.nutrition_tags/);
  assert.match(sql, /'feedingEase', e\.feeding_ease/);
  assert.match(sql, /feeding_ease = coalesce\(v_entry ->> 'feedingEase'/);
});
