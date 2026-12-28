import assert from 'node:assert/strict';
import fs from 'node:fs';

const sql = fs.readFileSync(new URL('../supabase/migrations/20261212143200_system_incident_recurrence.sql', import.meta.url), 'utf8');
for (const required of [
  'SECURITY DEFINER',
  "SET search_path TO ''",
  'pg_advisory_xact_lock',
  'occurrence_count = occurrence_count + 1',
  "'INCIDENT_REOCCURRED'",
  'RETURNING occurrence_count INTO v_occurrence_count',
  'REVOKE ALL ON FUNCTION',
  'GRANT EXECUTE ON FUNCTION',
  'TO service_role'
]) assert.ok(sql.includes(required), 'missing SQL contract: ' + required);
assert.ok(!sql.includes('GRANT EXECUTE ON FUNCTION public.kdj_open_system_incident(text, text, text, text, jsonb, text, text) TO anon'));
console.log('PASS: Incident recurrence migration source contract.');
