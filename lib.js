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
    if (!t.date) g.nodate.push(t);
    else if (t.date < today || (t.date === today && t.time && t.time < nowHM)) {
      if (!t.done) g.overdue.push(t);
      else if (t.date === today) g.today.push(t); // done earlier today: still shown
      // done on a past day: hidden (kept in tasks.json)
    } else if (t.date === today) g.today.push(t);
    else g.upcoming.push(t);
  }
  const key = (t) => `${t.done ? 1 : 0}|${t.date || ""}|${t.time || "99"}|${t.title.toLowerCase()}`;
  for (const k in g) g[k].sort((a, b) => key(a).localeCompare(key(b)));
  return g;
}

if (typeof module !== "undefined") module.exports = { linkParts, groupTasks, dueAt };
