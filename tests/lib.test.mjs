import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { linkParts, groupTasks, dueAt, calendarDays, shiftAnchor, tasksOn, archived, occursOn, nextOccurrence, repeatLabel, zonedToUtc, ymdInTz, snapMin, layoutLanes, pruneArchive } = createRequire(import.meta.url)("../lib.js");

// linkify: only http/https, trailing punctuation dropped, everything else plain text
assert.deepEqual(linkParts("see https://a.com/x?y=1. ok"), [{ text: "see " }, { text: "https://a.com/x?y=1", href: "https://a.com/x?y=1" }, { text: ". ok" }]);
assert.deepEqual(linkParts("javascript:alert(1) <b>hi</b> ftp://x"), [{ text: "javascript:alert(1) <b>hi</b> ftp://x" }]);
const ob = "obsidian://open?vault=Obsidian%20Vault&file=03_Systems%2FSpeech";
assert.deepEqual(linkParts("note: " + ob), [{ text: "note: " }, { text: ob, href: ob }]);
assert.equal(snapMin(5 * 60, 15, 360, 1380), 360); // 6 AM floor
assert.equal(snapMin(23 * 60 + 30, 15, 360, 1380), 22 * 60 + 45); // last slot before 11 PM
assert.equal(linkParts("(http://a.com)").find((p) => p.href).href, "http://a.com");
assert.deepEqual(linkParts(""), []);

// grouping at 2026-12-13 14:00 local
const now = new Date(2026, 11, 13, 14, 0);
const T = (id, date, time, done = false) => ({ id, title: id, date, time, done });
const g = groupTasks([
  T("past", "2026-12-12", null), T("earlier", "2026-12-13", "09:00"), T("later", "2026-12-13", "18:00"),
  T("allday", "2026-12-13", null), T("tomorrow", "2026-12-14", "08:00"), T("none", null, null),
  T("doneEarlier", "2026-12-13", "09:00", true), T("doneOld", "2026-12-01", null, true),
], now);
const ids = (k) => g[k].map((t) => t.id);
assert.deepEqual(ids("overdue"), ["past", "earlier"]);
assert.deepEqual(ids("today"), ["later", "allday"]); // completed tasks are archived, not listed
assert.deepEqual(ids("upcoming"), ["tomorrow"]);
assert.deepEqual(ids("nodate"), ["none"]);
assert.ok(!Object.values(g).flat().some((t) => t.id === "doneOld"));

// dueAt needs both date and time
assert.equal(dueAt({ date: "2026-12-14", time: null }), null);
assert.equal(dueAt({ date: "2026-12-14", time: "07:00" }), new Date(2026, 11, 14, 7, 0).toISOString());
// calendar: 2026-12-13 is a Sunday
assert.deepEqual(calendarDays("day", "2026-12-16"), ["2026-12-16"]);
assert.deepEqual(calendarDays("3day", "2026-12-30"), ["2026-12-30", "2026-12-31", "2027-01-01"]);
assert.deepEqual(calendarDays("week", "2026-12-16"), ["2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"]);
const month = calendarDays("month", "2026-12-16");
assert.equal(month[0], "2026-11-29"); assert.equal(month.at(-1), "2027-01-02"); assert.equal(month.length % 7, 0);
assert.equal(calendarDays("month", "2026-02-10").length, 28); // Feb 2026 starts Sunday, ends Saturday
assert.equal(shiftAnchor("month", "2026-01-31", 1), "2026-02-01");
assert.equal(shiftAnchor("week", "2026-12-16", -1), "2026-12-09");
assert.equal(shiftAnchor("3day", "2026-12-16", 1), "2026-12-19");
const cal = [T("b", "2026-12-14", "09:00"), T("a", "2026-12-14", null), T("x", "2026-12-14", "08:00", true)];
assert.deepEqual(tasksOn(cal, "2026-12-14").map((t) => t.id), ["a", "b"]);
assert.deepEqual(archived([{ id: 1, done: true, completedAt: "2026-12-01" }, { id: 2, done: true, completedAt: "2026-12-10" }, { id: 3, done: false }]).map((t) => t.id), [2, 1]);
// recurrence (anchors: 2026-12-14 Mon, 2026-12-08 = 2nd Tue, 2026-01-31, 2028-02-29 leap)
const R = (kind, anchor, extra = {}) => ({ kind, anchor, ...extra });
const next = (r, from, n = 4) => { const out = []; let d = from; for (let i = 0; i < n; i++) { d = nextOccurrence(r, d); out.push(d); d = addDaysT(d, 1); } return out; };
const addDaysT = (s, n) => { const d = new Date(s + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
assert.deepEqual(next(R("daily", "2026-12-14"), "2026-12-01", 3), ["2026-12-14", "2026-12-15", "2026-12-16"]);
assert.deepEqual(next(R("everyN", "2026-12-14", { every: 3 }), "2026-12-15", 3), ["2026-12-17", "2026-12-20", "2026-12-23"]);
assert.deepEqual(next(R("weekly", "2026-12-14"), "2026-12-15", 2), ["2026-12-21", "2026-12-28"]);
assert.deepEqual(next(R("multi", "2026-12-14", { days: [1, 3, 5] }), "2026-12-14", 4), ["2026-12-14", "2026-12-16", "2026-12-18", "2026-12-21"]);
assert.deepEqual(next(R("weekdays", "2026-12-18"), "2026-12-18", 3), ["2026-12-18", "2026-12-21", "2026-12-22"]);
assert.deepEqual(next(R("weekends", "2026-12-14"), "2026-12-14", 3), ["2026-12-19", "2026-12-20", "2026-12-26"]);
assert.deepEqual(next(R("biweekly", "2026-12-18"), "2026-12-19", 2), ["2027-01-01", "2027-01-15"]);
assert.deepEqual(next(R("monthlyDate", "2026-01-31"), "2026-02-01", 3), ["2026-02-28", "2026-03-31", "2026-04-30"]); // clamps short months
assert.deepEqual(next(R("monthlyWeekday", "2026-12-08"), "2026-12-09", 3), ["2027-01-12", "2027-02-09", "2027-03-09"]); // 2nd Tuesday
assert.deepEqual(next(R("monthlyWeekday", "2026-12-29"), "2026-12-30", 2), ["2027-01-26", "2027-02-23"]); // 5th Tue -> last Tue
assert.deepEqual(next(R("quarterly", "2026-01-15"), "2026-01-16", 3), ["2026-04-15", "2026-07-15", "2026-10-15"]);
assert.deepEqual(next(R("semiannual", "2026-01-15"), "2026-01-16", 2), ["2026-07-15", "2027-01-15"]);
assert.deepEqual(next(R("annual", "2027-01-01"), "2027-01-02", 2), ["2028-01-01", "2029-01-01"]);
assert.deepEqual(next(R("annual", "2028-02-29"), "2028-03-01", 1), ["2029-02-28"]);
assert.equal(occursOn(R("daily", "2026-12-14"), "2026-12-13"), false); // never before the anchor
assert.equal(repeatLabel(R("monthlyWeekday", "2026-12-08")), "Monthly on the 2nd Tuesday");
assert.equal(repeatLabel(R("monthlyDate", "2026-01-22")), "Monthly on the 22nd");
assert.equal(repeatLabel(R("monthlyDate", "2026-01-11")), "Monthly on the 11th");
assert.equal(repeatLabel(R("biweekly", "2026-12-18")), "Every other Friday");
assert.equal(repeatLabel(R("multi", "2026-12-14", { days: [5, 1, 3] })), "Mon, Wed, Fri");
// calendar shows future occurrences of a repeating task, starting at its pending date
const rt = { id: "r", title: "r", date: "2026-12-14", time: "08:00", done: false, repeat: R("weekly", "2026-12-07") };
assert.equal(tasksOn([rt], "2026-12-21").length, 1);
assert.equal(tasksOn([rt], "2026-12-07").length, 0); // before the pending date (already done)
// time zones: 8:00 in Chicago is 14:00Z in winter, 13:00Z in summer
assert.equal(zonedToUtc("2026-12-14", "08:00", "America/Chicago"), "2026-12-14T14:00:00.000Z");
assert.equal(zonedToUtc("2026-07-14", "08:00", "America/Chicago"), "2026-07-14T13:00:00.000Z");
assert.equal(zonedToUtc("2026-03-08", "03:30", "America/Chicago"), "2026-03-08T08:30:00.000Z"); // just after spring-forward
assert.equal(ymdInTz(Date.parse("2026-12-14T04:00:00Z"), "America/Chicago"), "2026-12-13");
// skipped dates (edited or moved on their own)
assert.deepEqual(next(R("daily", "2026-12-14", { skip: ["2026-12-15"] }), "2026-12-14", 3), ["2026-12-14", "2026-12-16", "2026-12-17"]);
// time grid
assert.equal(snapMin(7 * 60 + 52), 7 * 60 + 45);
assert.equal(snapMin(7 * 60 + 53), 8 * 60);
assert.equal(snapMin(-20), 0);
assert.equal(snapMin(24 * 60 + 5), 23 * 60 + 45);
const lanes = layoutLanes([{ start: 540 }, { start: 550 }, { start: 600 }, { start: 560 }]).map((x) => [x.item.start, x.lane, x.lanes]);
assert.deepEqual(lanes, [[540, 0, 3], [550, 1, 3], [560, 2, 3], [600, 0, 1]]);
// archive: completed tasks go after 14 days; open tasks never
const NOW = Date.parse("2026-12-30T12:00:00Z");
const pr = pruneArchive([
  { id: "a", done: true, completedAt: "2026-12-15T11:00:00Z" }, // 15 days
  { id: "b", done: true, completedAt: "2026-12-17T12:00:00Z" }, // 13 days
  { id: "c", done: false, created: "2026-01-01T00:00:00Z" },
  { id: "d", done: true, updated: "2026-11-01T00:00:00Z" },     // no completedAt: falls back to updated
  { id: "e", done: true },                                       // no dates: kept
], NOW).map((x) => x.id);
assert.deepEqual(pr, ["b", "c", "e"]);
console.log("lib ok");
