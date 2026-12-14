// Unit test for run(): window sends, no duplicates, catch-up of missed reminders, burst.
import assert from "node:assert/strict";
import { run, taskReminders, tasksToReminders } from "../src/index.js";
const store = new Map();
const KV = {
  delete: async (k) => void store.delete(k),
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
  { id: "f", title: "F", due: iso(T + 60_000) },            // next minute: sent ahead, on the second
  { id: "g", title: "G", due: iso(T + 120_000) },           // further out: later run
  { id: "p", title: "P", due: iso(T - 90_000) },            // previous window, within settle: skip
]));
let r = await run(env, T, fakeFetch);
assert.deepEqual(r.sent.map((s) => s.id).sort(), ["a", "b1", "b2", "b3", "b4", "b5", "f", "m1", "m2"]);
assert.ok(r.sent.find((s) => s.id === "m1").late);
r = await run(env, T, fakeFetch); // same run again: nothing twice
assert.equal(r.sent.length, 0);
r = await run(env, T + 60_000, fakeFetch);
assert.deepEqual(r.sent.map((s) => s.id).sort(), ["g", "p"]); // g sent ahead; p caught up once settled
assert.equal(calls.length, 11);
assert.equal(JSON.parse(store.get("log")).length, 2);
// retry cap: a failing reminder is tried MAX_ATTEMPTS times, then given up
store.set("reminders", JSON.stringify([{ id: "x", title: "X", due: iso(T + 120_000) }]));
const failFetch = async () => ({ ok: false, status: 429, text: async () => "nope" });
let tries = 0;
for (let i = 0; i < 6; i++) tries += (await run(env, T + 300_000 + i * 60_000, failFetch)).failed.length;
assert.equal(tries, 3);
// tasks.json -> reminders: every open task with dueAt
const ghFetch = async () => ({ ok: true, json: async () => [
  { id: "t1", title: "Gym", notify: true, done: false, date: "2026-01-02", time: "07:00", dueAt: "2026-01-02T13:00:00.000Z", description: "https://x.com" },
  { id: "t2", title: "Off", notify: false, done: false, date: "2026-01-02", time: "07:00", dueAt: "2026-01-02T13:00:00.000Z" },
  { id: "t3", title: "Done", notify: true, done: true, date: "2026-01-02", time: "07:00", dueAt: "2026-01-02T13:00:00.000Z" },
  { id: "t4", title: "No time", notify: true, done: false, dueAt: null },
] });
const tr = await taskReminders({ GH_REPO: "o/r" }, ghFetch);
assert.deepEqual(tr.map((r) => r.id), ["task:t1:2026-01-02T13:00:00.000Z", "task:t2:2026-01-02T13:00:00.000Z"]); // notify flag ignored
assert.deepEqual(await taskReminders({}, ghFetch), []);
// repeating: weekday 8:00 in Chicago; on Mon 2026-12-14 at 14:00:30Z it is due 14:00Z
const rep = [{ id: "w", title: "Standup", date: "2026-12-14", time: "08:00", tz: "America/Chicago", repeat: { kind: "weekdays", anchor: "2026-12-14" } }];
let rr = tasksToReminders(rep, Date.parse("2026-12-14T14:00:30Z"));
assert.deepEqual(rr.map((r) => r.due), ["2026-12-14T14:00:00.000Z"]);
rr = tasksToReminders(rep, Date.parse("2026-12-16T14:00:30Z")); // Wed: Tue (missed) + Wed, even though Mon wasn't checked off
assert.deepEqual(rr.map((r) => r.due), ["2026-12-15T14:00:00.000Z", "2026-12-16T14:00:00.000Z"]);
rr = tasksToReminders(rep, Date.parse("2026-12-19T14:00:30Z")); // Sat: only Fri from yesterday
assert.deepEqual(rr.map((r) => r.due), ["2026-12-18T14:00:00.000Z"]);
assert.equal(tasksToReminders([{ ...rep[0], date: "2026-12-17" }], Date.parse("2026-12-16T14:00:30Z")).length, 0); // already advanced past
// end to end: the cron run sends the repeating occurrence once
store.clear(); store.set("reminders", "[]"); calls.length = 0;
const ghRep = async () => ({ ok: true, json: async () => rep });
const sched = Date.parse("2026-12-14T14:00:28Z");
const envR = { KV, TG_TOKEN: "x", TG_CHAT: "1", GH_REPO: "o/r" };
const both = async (url, init) => (String(url).includes("api.github.com") ? ghRep() : fakeFetch(url, init));
assert.equal((await run(envR, sched, both)).sent.length, 1);
assert.equal((await run(envR, sched + 60_000, both)).sent.length, 0);
// expired token: no alert for a blip, one alert after 10 min, none again that day, cleared on recovery
store.clear(); store.set("reminders", "[]"); calls.length = 0;
let ghOk = false;
const gh401 = async (url, init) => (String(url).includes("api.github.com") ? (ghOk ? ghRep() : { ok: false, status: 401, json: async () => ({}) }) : fakeFetch(url, init));
const t0 = Date.parse("2026-12-20T15:00:28Z");
for (let m = 0; m <= 30; m++) await run(envR, t0 + m * 60_000, gh401);
assert.equal(calls.length, 1);
assert.match(calls[0], /GH_TOKEN/);
ghOk = true; await run(envR, t0 + 31 * 60_000, gh401);
assert.equal(store.has("gh-fail-since"), false);
// compact message: title, notes on the next line, nothing else
store.clear(); store.set("reminders", JSON.stringify([{ id: "m1", title: "Lunch", description: "Bring the salad\n", due: "2026-12-20T18:00:00Z" }, { id: "m2", title: "Gym", due: "2026-12-20T18:00:00Z" }]));
calls.length = 0;
await run({ KV, TG_TOKEN: "x", TG_CHAT: "1" }, Date.parse("2026-12-20T18:00:28Z"), fakeFetch);
assert.deepEqual(calls.sort(), ["Gym", "Lunch\nBring the salad"]);
// look-ahead: a run at 18:00:13 (scheduled 18:00:00) sends the 18:01 reminder at 18:01:00, and the 18:01 run skips it
store.clear(); calls.length = 0;
store.set("reminders", JSON.stringify([{ id: "la", title: "Ahead", due: "2026-12-21T18:01:00Z" }]));
let clock = Date.parse("2026-12-21T18:00:13Z"); const slept = [];
const opts = { now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; } };
const env0 = { KV, TG_TOKEN: "x", TG_CHAT: "1" };
let res = await run(env0, Date.parse("2026-12-21T18:00:00Z"), fakeFetch, opts);
assert.deepEqual([res.sent.length, res.sent[0].delayMs, slept[0]], [1, 0, 47_000]);
clock = Date.parse("2026-12-21T18:01:13Z");
res = await run(env0, Date.parse("2026-12-21T18:01:00Z"), fakeFetch, opts);
assert.equal(res.sent.length, 0);
assert.deepEqual(calls, ["Ahead"]);
// a failed look-ahead send is retried by the next run
store.clear(); calls.length = 0; clock = Date.parse("2026-12-21T18:00:13Z");
store.set("reminders", JSON.stringify([{ id: "lb", title: "Retry", due: "2026-12-21T18:01:00Z" }]));
res = await run(env0, Date.parse("2026-12-21T18:00:00Z"), failFetch, opts);
assert.equal(store.has("sent:lb"), false);
clock = Date.parse("2026-12-21T18:01:13Z");
res = await run(env0, Date.parse("2026-12-21T18:01:00Z"), fakeFetch, opts);
assert.equal(res.sent.length, 1);
console.log("ok", calls.length, "sends; retry cap", tries, "; tasks", tr.length, "; repeat ok");
