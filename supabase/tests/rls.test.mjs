// Checks the database rules against a real Postgres (PGlite), without Supabase:
//   cd supabase/tests && npm install && npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const ANA = "00000000-0000-0000-0000-00000000000a";
const BEN = "00000000-0000-0000-0000-00000000000b";
const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

async function setup() {
  const db = new PGlite();
  // The parts of Supabase that the schema relies on, including its default
  // of granting new tables and functions to the public API roles.
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    insert into auth.users values ('${ANA}'), ('${BEN}');`);
  await db.exec(schema);
  await db.exec(schema); // running it twice must be harmless
  const as = async (uid, sql) => {
    await db.exec(`set role ${uid ? "authenticated" : "anon"}; select set_config('request.uid', '${uid ?? ""}', false);`);
    try {
      return await db.query(sql);
    } finally {
      await db.exec("reset role; select set_config('request.uid', '', false);");
    }
  };
  return { db, as };
}
const add = `insert into practice_sessions (language, dialect, scenario) values ('German','Bavarian','Food') returning id, user_id`;

test("a user sees, edits and deletes only their own sessions", async () => {
  const { as } = await setup();
  const { rows } = await as(ANA, add);
  assert.equal(rows[0].user_id, ANA);
  assert.equal((await as(ANA, "select * from practice_sessions")).rows.length, 1);
  assert.equal((await as(BEN, "select * from practice_sessions")).rows.length, 0);
  assert.equal((await as(BEN, "update practice_sessions set scenario='x' returning id")).rows.length, 0);
  assert.equal((await as(BEN, "delete from practice_sessions returning id")).rows.length, 0);
  assert.equal((await as(ANA, "update practice_sessions set user_turns=2 returning id")).rows.length, 1);
});

test("saving repeatedly updates one's own session and can't take over another's", async () => {
  const { as } = await setup();
  const id = "11111111-1111-1111-1111-111111111111";
  // The statement that supabase-js upsert() turns into.
  const upsert = (turns) => `insert into practice_sessions (id, language, dialect, scenario, proficiency, user_turns, clean_turns, transcript)
    values ('${id}','a','b','c','d',${turns},0,'[]') on conflict (id) do update set id=excluded.id, language=excluded.language,
    dialect=excluded.dialect, scenario=excluded.scenario, proficiency=excluded.proficiency, user_turns=excluded.user_turns,
    clean_turns=excluded.clean_turns, transcript=excluded.transcript`;
  await as(ANA, upsert(1));
  await as(ANA, upsert(2));
  await assert.rejects(as(BEN, upsert(99)));
  assert.deepEqual((await as(ANA, "select user_turns from practice_sessions")).rows, [{ user_turns: 2 }]);
});

test("nobody can save a session under someone else's name", async () => {
  const { as } = await setup();
  await assert.rejects(as(BEN, `insert into practice_sessions (user_id, language, dialect, scenario) values ('${ANA}','a','b','c')`));
  await as(BEN, add);
  await assert.rejects(as(BEN, `update practice_sessions set user_id='${ANA}'`));
});

test("visitors who aren't signed in get nothing", async () => {
  const { as } = await setup();
  await as(ANA, add);
  for (const sql of ["select * from practice_sessions", "select * from session_claims", add,
    "select claim_practice_session()", "select delete_my_account()"]) await assert.rejects(as(null, sql), sql);
});

test("the daily limit holds and can't be reset by the user", async () => {
  const { as } = await setup();
  const claim = async (u) => (await as(u, "select claim_practice_session() as r")).rows[0].r;
  for (let i = 0; i < 20; i++) assert.equal((await claim(ANA)).allowed, true);
  assert.deepEqual(await claim(ANA), { allowed: false, used: 20, limit: 20 });
  assert.equal((await claim(BEN)).allowed, true);
  await assert.rejects(as(ANA, "delete from session_claims"));
  await assert.rejects(as(ANA, "select * from session_claims"));
});

test("oversized transcripts are refused and old sessions are trimmed", async () => {
  const { as } = await setup();
  await assert.rejects(as(ANA, `insert into practice_sessions (language,dialect,scenario,transcript) values ('a','b','c', jsonb_build_array(repeat('x', 500000)))`));
  await as(ANA, `insert into practice_sessions (language,dialect,scenario) select 'a','b','c' from generate_series(1, 205)`);
  assert.equal((await as(ANA, "select * from practice_sessions")).rows.length, 200);
});

test("deleting an account removes all of that user's data and nobody else's", async () => {
  const { db, as } = await setup();
  await as(ANA, add); await as(BEN, add); await as(ANA, "select claim_practice_session()");
  await as(ANA, "select delete_my_account()");
  assert.deepEqual((await db.query("select id from auth.users")).rows, [{ id: BEN }]);
  assert.equal((await db.query("select * from practice_sessions")).rows.length, 1);
  assert.equal((await db.query("select * from session_claims")).rows.length, 0);
});
