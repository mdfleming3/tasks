import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { linkParts, groupTasks, dueAt, calendarDays, shiftAnchor, tasksOn, archived } = createRequire(import.meta.url)("../lib.js");

// linkify: only http/https, trailing punctuation dropped, everything else plain text
assert.deepEqual(linkParts("see https://a.com/x?y=1. ok"), [{ text: "see " }, { text: "https://a.com/x?y=1", href: "https://a.com/x?y=1" }, { text: ". ok" }]);
assert.deepEqual(linkParts("javascript:alert(1) <b>hi</b> ftp://x"), [{ text: "javascript:alert(1) <b>hi</b> ftp://x" }]);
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
console.log("lib ok");
