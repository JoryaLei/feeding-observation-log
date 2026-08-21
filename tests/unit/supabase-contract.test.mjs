import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migrationUrl = new URL("../../supabase/migrations/20260818_feeding_observation.sql", import.meta.url);
const sql = await readFile(migrationUrl, "utf8");
const pullStart = sql.indexOf("create or replace function public.pull_all_changes()");
const pullEnd = sql.indexOf("create or replace function public.delete_my_cloud_data()", pullStart);
const pullSql = sql.slice(pullStart, pullEnd);

test("milk quantities reject non-finite and invalid ranges", () => {
  assert.match(sql, /check\s*\(\s*isfinite\(offered_ml\)\s*and\s*isfinite\(consumed_ml\)\s*and\s*offered_ml >= 0\s*and\s*consumed_ml >= 0\s*and\s*consumed_ml <= offered_ml\s*\)/s);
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

test("food entry order maps the local sortOrder field to SQL position", () => {
  assert.match(sql, /position = coalesce\(nullif\(coalesce\(v_entry ->> 'sortOrder', v_entry ->> 'position'\), ''\)::integer, position\)/);
  assert.equal(sql.match(/'sortOrder', e\.position/g)?.length, 2);
  assert.doesNotMatch(sql, /'position', e\.position/);
});
