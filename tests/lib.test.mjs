import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { linkParts, groupTasks, dueAt } = createRequire(import.meta.url)("../lib.js");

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
assert.deepEqual(ids("today"), ["later", "allday", "doneEarlier"]); // timed first, done last
assert.deepEqual(ids("upcoming"), ["tomorrow"]);
assert.deepEqual(ids("nodate"), ["none"]);
assert.ok(!Object.values(g).flat().some((t) => t.id === "doneOld"));

// dueAt needs both date and time
assert.equal(dueAt({ date: "2026-12-14", time: null }), null);
assert.equal(dueAt({ date: "2026-12-14", time: "07:00" }), new Date(2026, 11, 14, 7, 0).toISOString());
console.log("lib ok");
