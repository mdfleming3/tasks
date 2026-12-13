// Unit test for run(): window sends, no duplicates, catch-up of missed reminders, burst.
import assert from "node:assert/strict";
import { run, taskReminders } from "../src/index.js";
const store = new Map();
const KV = {
  get: async (k, t) => (store.has(k) ? (t === "json" ? JSON.parse(store.get(k)) : store.get(k)) : null),
  put: async (k, v) => void store.set(k, v),
};
const calls = [];
const fakeFetch = async (url, init) => (calls.push(JSON.parse(init.body).text), { ok: true });
const env = { KV, TG_TOKEN: "x", TG_CHAT: "1" };
const T = Date.UTC(2026, 0, 1, 7, 0); // 07:00 run
const iso = (ms) => new Date(ms).toISOString();
store.set("reminders", JSON.stringify([
  { id: "a", title: "A", due: iso(T) },                     // exact round time
  ...[1, 2, 3, 4, 5].map((n) => ({ id: "b" + n, title: "B" + n, due: iso(T - 30_000) })), // burst
  { id: "m1", title: "M1", due: iso(T - 10 * 60_000) },     // missed (cron paused)
  { id: "m2", title: "M2", due: iso(T - 9 * 60_000) },
  { id: "f", title: "F", due: iso(T + 60_000) },            // future
  { id: "p", title: "P", due: iso(T - 90_000) },            // previous window, within settle: skip
]));
let r = await run(env, T, fakeFetch);
assert.deepEqual(r.sent.map((s) => s.id).sort(), ["a", "b1", "b2", "b3", "b4", "b5", "m1", "m2"]);
assert.ok(r.sent.find((s) => s.id === "m1").late);
r = await run(env, T, fakeFetch); // same run again: nothing twice
assert.equal(r.sent.length, 0);
r = await run(env, T + 60_000, fakeFetch);
assert.deepEqual(r.sent.map((s) => s.id).sort(), ["f", "p"]); // p caught up once settled
assert.equal(calls.length, 10);
assert.equal(JSON.parse(store.get("log")).length, 2);
// retry cap: a failing reminder is tried MAX_ATTEMPTS times, then given up
store.set("reminders", JSON.stringify([{ id: "x", title: "X", due: iso(T + 120_000) }]));
const failFetch = async () => ({ ok: false, status: 429, text: async () => "nope" });
let tries = 0;
for (let i = 0; i < 6; i++) tries += (await run(env, T + 300_000 + i * 60_000, failFetch)).failed.length;
assert.equal(tries, 3);
// tasks.json -> reminders: every open task with dueAt
const ghFetch = async () => ({ ok: true, json: async () => [
  { id: "t1", title: "Gym", notify: true, done: false, dueAt: "2026-01-02T13:00:00.000Z", description: "https://x.com" },
  { id: "t2", title: "Off", notify: false, done: false, dueAt: "2026-01-02T13:00:00.000Z" },
  { id: "t3", title: "Done", notify: true, done: true, dueAt: "2026-01-02T13:00:00.000Z" },
  { id: "t4", title: "No time", notify: true, done: false, dueAt: null },
] });
const tr = await taskReminders({ GH_REPO: "o/r" }, ghFetch);
assert.deepEqual(tr.map((r) => r.id), ["task:t1:2026-01-02T13:00:00.000Z", "task:t2:2026-01-02T13:00:00.000Z"]); // notify flag ignored
assert.deepEqual(await taskReminders({}, ghFetch), []);
console.log("ok", calls.length, "sends; retry cap", tries, "; tasks", tr.length);
