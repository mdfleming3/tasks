// Pure helpers shared by the app (and unit tested in tests/lib.test.mjs).
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Split text into plain-text and http(s) link parts. Nothing else is ever treated as markup.
function linkParts(text) {
  const parts = [];
  const re = /(?:https?|obsidian):\/\/[^\s<>"']+/g; // web links and Obsidian notes; nothing else (no javascript: etc.)
  let last = 0, m;
  while ((m = re.exec(text))) {
    let url = m[0];
    const trail = url.match(/[.,;:!?)\]]+$/);
    if (trail) url = url.slice(0, -trail[0].length);
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    parts.push({ text: url, href: url });
    last = m.index + url.length;
    re.lastIndex = last;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

// Due instant as ISO string (with the device's offset baked in), or null.
function dueAt(task) {
  if (!task.date || !task.time) return null;
  return new Date(`${task.date}T${task.time}:00`).toISOString();
}

function groupTasks(tasks, now = new Date()) {
  const today = ymd(now);
  const nowHM = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const g = { overdue: [], today: [], upcoming: [], nodate: [] };
  for (const t of tasks) {
    if (t.done) continue; // completed tasks live in the Archive view
    if (!t.date) g.nodate.push(t);
    else if (t.date < today || (t.date === today && t.time && t.time < nowHM)) g.overdue.push(t);
    else if (t.date === today) g.today.push(t);
    else g.upcoming.push(t);
  }
  const key = (t) => `${t.date || ""}|${t.time || "99"}|${t.title.toLowerCase()}`;
  for (const k in g) g[k].sort((a, b) => key(a).localeCompare(key(b)));
  return g;
}

// ---------- calendar ----------
const parseYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const startOfWeek = (s) => addDays(s, -parseYmd(s).getDay()); // Sunday start

// Dates shown for a mode. Month returns whole weeks covering the month.
function calendarDays(mode, anchor) {
  if (mode === "day") return [anchor];
  if (mode === "3day") return [0, 1, 2].map((i) => addDays(anchor, i));
  if (mode === "week") { const s = startOfWeek(anchor); return [...Array(7)].map((_, i) => addDays(s, i)); }
  const first = anchor.slice(0, 8) + "01";
  const d = parseYmd(first); d.setMonth(d.getMonth() + 1, 0);
  const last = ymd(d);
  const days = [];
  for (let x = startOfWeek(first); x <= last || parseYmd(x).getDay() !== 0; x = addDays(x, 1)) days.push(x);
  return days;
}

function shiftAnchor(mode, anchor, dir) {
  if (mode === "month") { const d = parseYmd(anchor.slice(0, 8) + "01"); d.setMonth(d.getMonth() + dir); return ymd(d); }
  return addDays(anchor, dir * { day: 1, "3day": 3, week: 7 }[mode]);
}

// Open tasks on a date: untimed first, then by time.
function tasksOn(tasks, date) {
  return tasks.filter((t) => !t.done && t.date && (t.date === date || (t.repeat && date > t.date && occursOn(t.repeat, date))))
    .sort((a, b) => `${a.time || ""}|${a.title}`.localeCompare(`${b.time || ""}|${b.title}`));
}

// Completed tasks, most recently completed first.
// Completed tasks are deleted 14 days after completion (git history still has them).
const ARCHIVE_DAYS = 14;
function expired(t, now = Date.now()) {
  const at = Date.parse(t.completedAt || t.updated || t.created || "");
  return !!t.done && !isNaN(at) && now - at > ARCHIVE_DAYS * 864e5;
}
function pruneArchive(all, now = Date.now()) {
  for (let i = all.length - 1; i >= 0; i--) if (expired(all[i], now)) all.splice(i, 1);
  return all;
}

function archived(tasks) {
  return tasks.filter((t) => t.done && !expired(t)).sort((a, b) => (b.completedAt || b.updated || "").localeCompare(a.completedAt || a.updated || ""));
}

// ---------- recurrence ----------
// repeat = { kind, anchor: "YYYY-MM-DD" (first date; keeps parity and day-of-month), every?: n, days?: [0-6] }
const REPEAT_KINDS = {
  daily: "Daily", everyN: "Every X days", weekly: "Weekly", multi: "Multiple days per week",
  weekdays: "Weekdays (Mon–Fri)", weekends: "Weekends (Sat–Sun)", biweekly: "Every other week",
  monthlyDate: "Monthly on this date", monthlyWeekday: "Monthly on this weekday",
  quarterly: "Every 3 months", semiannual: "Every 6 months", annual: "Every year",
};
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dow = (s) => parseYmd(s).getDay();
const daysBetween = (a, b) => Math.round((Date.UTC(...b.split("-").map((n, i) => n - (i === 1))) - Date.UTC(...a.split("-").map((n, i) => n - (i === 1)))) / 864e5);
const daysInMonth = (s) => new Date(+s.slice(0, 4), +s.slice(5, 7), 0).getDate();
const monthsBetween = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
const nthOf = (s) => Math.ceil(+s.slice(8) / 7); // 1..5
const isLastOf = (s) => +s.slice(8) + 7 > daysInMonth(s);

function occursOn(r, d) {
  if (!r || d < r.anchor || (r.skip && r.skip.includes(d))) return false; // skip: dates moved or edited on their own
  const a = r.anchor, day = +d.slice(8), sameDay = day === Math.min(+a.slice(8), daysInMonth(d));
  switch (r.kind) {
    case "daily": return true;
    case "everyN": return daysBetween(a, d) % Math.max(1, r.every || 1) === 0;
    case "weekly": return dow(d) === dow(a);
    case "biweekly": return daysBetween(a, d) % 14 === 0;
    case "multi": return (r.days || []).includes(dow(d));
    case "weekdays": return dow(d) >= 1 && dow(d) <= 5;
    case "weekends": return dow(d) === 0 || dow(d) === 6;
    case "monthlyDate": return sameDay;
    case "quarterly": return sameDay && monthsBetween(a, d) % 3 === 0;
    case "semiannual": return sameDay && monthsBetween(a, d) % 6 === 0;
    case "annual": return a.slice(5, 7) === d.slice(5, 7) && sameDay;
    case "monthlyWeekday": // a 5th weekday means "last" so it happens every month
      return dow(d) === dow(a) && (nthOf(a) === 5 ? isLastOf(d) : nthOf(d) === nthOf(a));
  }
  return false;
}

// First occurrence on or after `from`.
function nextOccurrence(r, from) {
  let d = from < r.anchor ? r.anchor : from;
  for (let i = 0; i < 800; i++, d = addDays(d, 1)) if (occursOn(r, d)) return d;
  return null;
}

const ORD = ["", "1st", "2nd", "3rd", "4th", "last"];
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
function repeatLabel(r) {
  if (!r) return "";
  const a = r.anchor, long = (s) => parseYmd(s).toLocaleDateString("en-US", { weekday: "long" });
  switch (r.kind) {
    case "everyN": return `Every ${r.every} days`;
    case "weekly": return `Every ${long(a)}`;
    case "biweekly": return `Every other ${long(a)}`;
    case "multi": return (r.days || []).slice().sort().map((i) => DOW[i]).join(", ") || "Pick days";
    case "monthlyDate": return `Monthly on the ${ordinal(+a.slice(8))}`;
    case "monthlyWeekday": return `Monthly on the ${ORD[nthOf(a)]} ${long(a)}`;
    case "annual": return `Every year on ${parseYmd(a).toLocaleDateString("en-US", { month: "long", day: "numeric" })}`;
  }
  return REPEAT_KINDS[r.kind] || "";
}

// ---------- time zones (the Worker runs in UTC) ----------
function ymdInTz(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function tzOffsetMs(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(ms).map((x) => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
// Wall-clock date + time in tz -> UTC ISO string.
function zonedToUtc(date, time, tz) {
  const [y, m, d] = date.split("-").map(Number), [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let ms = guess - tzOffsetMs(guess, tz);
  ms = guess - tzOffsetMs(ms, tz); // second pass settles DST edges
  return new Date(ms).toISOString();
}

// ---------- time grid ----------
const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const snapMin = (m, step = 15, lo = 0, hi = 24 * 60) => Math.min(hi - step, Math.max(lo, Math.round(m / step) * step));
// items: [{start (min)}], each shown `len` min tall. Returns [{item, lane, lanes}] so overlaps sit side by side.
function layoutLanes(items, len = 30) {
  const sorted = items.slice().sort((a, b) => a.start - b.start), out = [];
  let cluster = [], end = -1;
  const flush = () => { const lanes = Math.max(...cluster.map((c) => c.lane)) + 1; cluster.forEach((c) => (c.lanes = lanes)); out.push(...cluster); cluster = []; };
  for (const item of sorted) {
    if (cluster.length && item.start >= end) flush(), (end = -1);
    const used = cluster.filter((c) => c.item.start + (c.item.len || len) > item.start).map((c) => c.lane);
    let lane = 0; while (used.includes(lane)) lane++;
    cluster.push({ item, lane }); end = Math.max(end, item.start + (item.len || len));
  }
  if (cluster.length) flush();
  return out;
}

if (typeof module !== "undefined") module.exports = { pruneArchive, expired, toMin, fromMin, snapMin, layoutLanes, REPEAT_KINDS, occursOn, nextOccurrence, repeatLabel, zonedToUtc, ymdInTz, linkParts, groupTasks, dueAt, ymd, addDays, calendarDays, shiftAnchor, tasksOn, archived };
