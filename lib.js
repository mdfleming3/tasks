// Pure helpers shared by the app (and unit tested in tests/lib.test.mjs).
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Split text into plain-text and http(s) link parts. Nothing else is ever treated as markup.
function linkParts(text) {
  const parts = [];
  const re = /https?:\/\/[^\s<>"']+/g;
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
  return tasks.filter((t) => !t.done && t.date === date)
    .sort((a, b) => `${a.time || ""}|${a.title}`.localeCompare(`${b.time || ""}|${b.title}`));
}

// Completed tasks, most recently completed first.
function archived(tasks) {
  return tasks.filter((t) => t.done).sort((a, b) => (b.completedAt || b.updated || "").localeCompare(a.completedAt || a.updated || ""));
}

if (typeof module !== "undefined") module.exports = { linkParts, groupTasks, dueAt, ymd, addDays, calendarDays, shiftAnchor, tasksOn, archived };
