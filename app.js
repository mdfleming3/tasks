// Tasks MVP: data/tasks.json in GitHub via the Contents API. Token lives only in localStorage.
const PATH = "data/tasks.json";
const LS = { repo: "tasks.repo", branch: "tasks.branch", token: "tasks.token", cache: "tasks.cache" };

// ---------- GitHub storage ----------
const b64encode = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, "")), (c) => c.charCodeAt(0)));

function settings() {
  return { repo: localStorage.getItem(LS.repo), branch: localStorage.getItem(LS.branch) || "main", token: localStorage.getItem(LS.token) };
}

async function gh(method, body) {
  const { repo, branch, token } = settings();
  const url = `https://api.github.com/repos/${repo}/contents/${PATH}` + (method === "GET" ? `?ref=${encodeURIComponent(branch)}` : "");
  const res = await fetch(url, {
    method,
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    body: body && JSON.stringify({ ...body, branch }),
  });
  return res;
}

let tasks = [];
let sha = null;

async function load() {
  const res = await gh("GET");
  if (res.status === 404) { tasks = []; sha = null; return; }
  if (!res.ok) throw new Error(`Load failed (${res.status})`);
  const d = await res.json();
  sha = d.sha;
  tasks = JSON.parse(b64decode(d.content) || "[]");
  localStorage.setItem(LS.cache, JSON.stringify(tasks));
}

// Apply fn to the task list and save. On a SHA conflict, reload and reapply (up to 3 tries).
async function mutate(fn, message) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const next = structuredClone(tasks);
    fn(next);
    const res = await gh("PUT", { message, content: b64encode(JSON.stringify(next, null, 2) + "\n"), ...(sha ? { sha } : {}) });
    if (res.ok) {
      sha = (await res.json()).content.sha;
      tasks = next;
      localStorage.setItem(LS.cache, JSON.stringify(tasks));
      return;
    }
    if (res.status === 409 || res.status === 422) { await load(); continue; }
    throw new Error(`Save failed (${res.status})`);
  }
  throw new Error("Save failed: the file kept changing. Try again.");
}

// ---------- UI ----------
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const statusEl = $("#status");
const taskDialog = $("#task-dialog"), taskForm = $("#task-form");
const settingsDialog = $("#settings-dialog"), settingsForm = $("#settings-form");
const VIEWS = ["list", "calendar", "archive"];
let editingId = null;
let cal = JSON.parse(localStorage.getItem("tasks.cal") || "null") || { mode: "week", anchor: ymd(new Date()) };
if (cal.mode === "day") cal.mode = "3day"; // Day view was removed
const phone = matchMedia("(max-width: 599px)"); // no calendar on phones

function setStatus(msg, isError = false) {
  statusEl.hidden = !msg;
  statusEl.textContent = msg || "";
  statusEl.classList.toggle("error", isError);
}

function renderDesc(target, text) {
  for (const p of linkParts(text)) {
    if (p.href) {
      const a = el("a", { href: p.href, textContent: p.text, target: "_blank", rel: "noopener noreferrer" });
      a.addEventListener("click", (e) => e.stopPropagation());
      target.append(a);
    } else target.append(document.createTextNode(p.text));
  }
}

const fmtTime = (t) => new Date(`2000-01-01T${t}:00`).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const fmtDay = (s, opts = { weekday: "short", month: "short", day: "numeric" }) => parseYmd(s).toLocaleDateString([], opts);
function fmtWhen(t) {
  if (!t.date) return "";
  return t.time ? `${fmtDay(t.date)} · ${fmtTime(t.time)}` : fmtDay(t.date);
}

function titleEl(t) {
  const title = el("div", { className: "task-title" });
  if (t.tag) title.append(el("span", { className: "task-tag", textContent: t.tag }));
  title.append(document.createTextNode(t.title));
  return title;
}

// One task row. meta: "when" (date and time), "time" (time only), or a custom string.
function taskRow(t, meta = "when", { canCheck = true } = {}) {
  const row = el("article", { className: "task" + (t.done ? " done" : "") });
  const cb = el("input", { type: "checkbox", checked: !!t.done, disabled: !canCheck });
  cb.setAttribute("aria-label", t.done ? "Restore" : "Complete");
  cb.addEventListener("change", () => setDone(t, cb.checked));
  const body = el("div", { className: "task-body" }, titleEl(t));
  body.addEventListener("click", () => openTask(t));
  const text = meta === "when" ? fmtWhen(t) : meta === "time" ? (t.time ? fmtTime(t.time) : "") : meta;
  const metaRow = el("div", { className: "task-meta" });
  if (text) metaRow.append(el("span", { className: "when", textContent: text }));
  if (t.repeat && !t.done) metaRow.append(el("span", { className: "repeat", textContent: "↻ " + repeatLabel(t.repeat) }));
  if (metaRow.childNodes.length) body.append(metaRow);
  if (t.description) { const d = el("div", { className: "task-desc" }); renderDesc(d, t.description); body.append(d); }
  row.append(cb, body);
  return row;
}

function setDone(t, done) {
  save((all) => {
    const x = all.find((y) => y.id === t.id);
    if (!x) return;
    if (done && x.repeat) {
      const { repeat, ...occurrence } = x;
      all.push({ ...occurrence, id: crypto.randomUUID(), seriesId: x.id, done: true, completedAt: new Date().toISOString() });
      x.date = nextOccurrence(x.repeat, addDays(x.date, 1));
      x.dueAt = dueAt(x);
      return;
    }
    x.done = done;
    if (done) x.completedAt = new Date().toISOString(); else delete x.completedAt;
  }, `${done ? "Complete" : "Restore"}: ${t.title}`);
}

// ---------- views ----------
function currentView() {
  const v = location.hash.replace(/^#\//, "");
  if (v === "calendar" && phone.matches) return "list";
  return VIEWS.includes(v) ? v : "list";
}

function render() {
  const view = currentView();
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  document.querySelectorAll(".tabs a[data-view]").forEach((a) => a.classList.toggle("on", a.dataset.view === (view === "archive" ? "list" : view)));
  ({ list: renderList, calendar: renderCalendar, archive: renderArchive })[view]();
}

function renderList() {
  const root = $("#view-list");
  root.replaceChildren();
  const g = groupTasks(tasks);
  const names = { overdue: "Overdue", today: "Today", upcoming: "Upcoming", nodate: "No date" };
  for (const key of Object.keys(names)) {
    if (!g[key].length) continue;
    const card = el("div", { className: "card" }, ...g[key].map((t) => taskRow(t)));
    root.append(el("section", { className: `group ${key}` }, el("h2", { textContent: names[key] }), card));
  }
  if (!root.childNodes.length) root.append(el("p", { className: "empty", textContent: "Nothing to do. Tap + to add a task." }));
  const n = archived(tasks).length;
  root.append(el("a", { className: "archive-link", href: "#/archive", textContent: n ? `Archive (${n}) →` : "Archive →" }));
}

function renderArchive() {
  const root = $("#view-archive");
  const done = archived(tasks);
  root.replaceChildren(el("a", { className: "back-link", href: "#/list", textContent: "← List" }), el("h2", { className: "view-title", textContent: "Archive" }));
  if (!done.length) { root.append(el("p", { className: "empty", textContent: "Completed tasks will appear here." })); return; }
  const when = (t) => (t.completedAt ? `Completed ${fmtDay(ymd(new Date(t.completedAt)))}` : "Completed");
  root.append(el("div", { className: "card" }, ...done.map((t) => taskRow(t, when(t)))));
  root.append(el("p", { className: "hint", textContent: "Uncheck a task to move it back to your list." }));
}

function renderCalendar() {
  localStorage.setItem("tasks.cal", JSON.stringify(cal));
  document.querySelectorAll("#cal-modes button").forEach((b) => b.classList.toggle("on", b.dataset.mode === cal.mode));
  const days = calendarDays(cal.mode, cal.anchor);
  const today = ymd(new Date());
  const title = cal.mode === "month" ? fmtDay(cal.anchor, { month: "long", year: "numeric" })
    : `${fmtDay(days[0], { month: "short", day: "numeric" })} – ${fmtDay(days.at(-1), { month: "short", day: "numeric" })}`;
  $("#cal-title").textContent = title;
  const body = $("#cal-body");
  body.replaceChildren();

  if (cal.mode === "month") {
    const month = cal.anchor.slice(0, 7);
    const grid = el("div", { className: "month" });
    for (const w of ["S", "M", "T", "W", "T", "F", "S"]) grid.append(el("div", { className: "dow", textContent: w }));
    for (const d of days) {
      const cell = el("div", { className: "mcell" + (d.slice(0, 7) !== month ? " out" : "") + (d === today ? " today" : "") });
      cell.append(el("div", { className: "mnum", textContent: String(Number(d.slice(8))) }));
      const items = tasksOn(tasks, d);
      for (const t of items.slice(0, 3)) {
        const chip = el("button", { type: "button", className: "mtask", textContent: (t.tag ? t.tag + " " : "") + t.title });
        chip.addEventListener("click", (e) => { e.stopPropagation(); openTask(t); });
        cell.append(chip);
      }
      if (items.length > 3) cell.append(el("div", { className: "mmore", textContent: `+${items.length - 3}` }));
      cell.addEventListener("click", () => { cal = { mode: "3day", anchor: d }; render(); });
      grid.append(cell);
    }
    body.append(grid);
    return;
  }

  const wrap = el("div", { className: `cal-days n${days.length}` });
  for (const d of days) {
    const items = tasksOn(tasks, d);
    const head = el("h2", { className: "cal-day-head" + (d === today ? " today" : ""), textContent: fmtDay(d) });
    const card = el("div", { className: "card" }, ...(items.length ? items.map((t) => taskRow(t, "time", { canCheck: !t.repeat || t.date === d })) : [el("div", { className: "cal-empty", textContent: "No tasks" })]));
    wrap.append(el("section", { className: "cal-day" }, head, card));
  }
  body.append(wrap);
}

window.addEventListener("hashchange", render);
phone.addEventListener("change", render);
$("#cal-modes").addEventListener("click", (e) => { const m = e.target.dataset.mode; if (m) { cal.mode = m; render(); } });
$("#cal-prev").addEventListener("click", () => { cal.anchor = shiftAnchor(cal.mode, cal.anchor, -1); render(); });
$("#cal-next").addEventListener("click", () => { cal.anchor = shiftAnchor(cal.mode, cal.anchor, 1); render(); });
$("#cal-today").addEventListener("click", () => { cal.anchor = ymd(new Date()); render(); });

// ---------- task sheet ----------
const f = taskForm.elements;
function syncChips() {
  const today = ymd(new Date());
  document.querySelectorAll("#date-chips [data-date]").forEach((b) => b.classList.toggle("on", b.dataset.date === "" ? !f.date.value : f.date.value === addDays(today, Number(b.dataset.date))));
  document.querySelectorAll("#time-chips [data-time]").forEach((b) => b.classList.toggle("on", b.dataset.time === f.time.value));
  $("#time-field").hidden = $("#repeat-field").hidden = !f.date.value; // time and repeat need a date
  f.date.classList.toggle("empty", !f.date.value);
  f.time.classList.toggle("empty", !f.time.value);
  syncRepeat();
}

let editingRepeat = null; // the rule being edited, to keep its anchor
let repeatDays = [];
function ruleFromForm() {
  const kind = f.repeat.value;
  if (!kind || !f.date.value) return null;
  const keep = editingRepeat && editingRepeat.kind === kind && f.date.value >= editingRepeat.anchor;
  const r = { kind, anchor: keep ? editingRepeat.anchor : f.date.value };
  if (kind === "everyN") r.every = Math.min(365, Math.max(2, Number(f.every.value) || 2));
  if (kind === "multi") r.days = repeatDays.slice().sort();
  return r;
}
function syncRepeat() {
  const kind = f.repeat.value;
  $("#repeat-every").hidden = kind !== "everyN";
  $("#repeat-days").hidden = kind !== "multi";
  document.querySelectorAll("#repeat-days [data-dow]").forEach((b) => b.classList.toggle("on", repeatDays.includes(Number(b.dataset.dow))));
  const r = ruleFromForm();
  const sum = $("#repeat-summary");
  sum.hidden = !r;
  if (!r) return;
  if (kind === "multi" && !r.days.length) { sum.textContent = "Pick at least one day."; return; }
  const next = nextOccurrence(r, f.date.value);
  sum.textContent = repeatLabel(r) + (f.time.value ? ` at ${fmtTime(f.time.value)}` : " · add a time to get reminders")
    + (next && next !== f.date.value ? ` · starts ${fmtDay(next)}` : "");
}
f.repeat.addEventListener("change", () => {
  if (f.repeat.value === "multi" && !repeatDays.length && f.date.value) repeatDays = [dow(f.date.value)];
  syncRepeat();
});
f.every.addEventListener("input", syncRepeat);
$("#repeat-days").addEventListener("click", (e) => {
  const v = e.target.dataset.dow;
  if (v === undefined) return;
  const n = Number(v);
  repeatDays = repeatDays.includes(n) ? repeatDays.filter((x) => x !== n) : [...repeatDays, n];
  syncRepeat();
});
$("#date-chips").addEventListener("click", (e) => {
  const v = e.target.dataset.date;
  if (v === undefined) return;
  f.date.value = v === "" ? "" : addDays(ymd(new Date()), Number(v));
  if (!f.date.value) f.time.value = "";
  syncChips();
});
$("#time-chips").addEventListener("click", (e) => {
  const v = e.target.dataset.time;
  if (v === undefined) return;
  f.time.value = v;
  syncChips();
});
f.date.addEventListener("input", syncChips);
f.time.addEventListener("input", syncChips);

function openTask(t, defaults = {}) {
  editingId = t ? t.id : null;
  taskForm.reset();
  $("#task-dialog-title").textContent = t ? "Edit task" : "New task";
  $("#delete-btn").hidden = !t;
  $("#done-field").hidden = !t; // never on a new task
  const src = t || defaults;
  for (const k of ["title", "date", "time", "description"]) f[k].value = src[k] || "";
  for (const r of f.tag) r.checked = !!t && r.value === t.tag;
  f.done.checked = !!t?.done;
  editingRepeat = t?.repeat || null;
  f.repeat.value = editingRepeat?.kind || "";
  f.every.value = editingRepeat?.every || 3;
  repeatDays = editingRepeat?.days?.slice() || [];
  syncChips();
  taskDialog.showModal();
  if (!t) f.title.focus();
}

async function save(fn, message) {
  if (!settings().token || !settings().repo) { render(); openSettings(); return; }
  setStatus("Saving…");
  try { await mutate(fn, message); setStatus(""); }
  catch (e) { setStatus(e instanceof TypeError ? "Couldn't reach GitHub. Your change wasn't saved." : e.message, true); }
  render();
}

taskForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const data = {
    title: f.title.value.trim(), date: f.date.value || null, time: f.date.value ? f.time.value || null : null,
    tag: f.tag.value, description: f.description.value,
  };
  data.repeat = ruleFromForm();
  if (data.repeat?.kind === "multi" && !data.repeat.days.length) { syncRepeat(); return; }
  if (data.repeat) data.date = nextOccurrence(data.repeat, data.date);
  data.tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  data.dueAt = dueAt(data);
  if (!data.title) return;
  taskDialog.close();
  const id = editingId;
  if (id) {
    const done = f.done.checked;
    save((all) => {
      const x = all.find((y) => y.id === id);
      if (!x) return;
      if (done && !x.done) x.completedAt = new Date().toISOString();
      if (!done) delete x.completedAt;
      Object.assign(x, data, { done, updated: new Date().toISOString() });
    }, `Edit: ${data.title}`);
  } else save((all) => all.push({ id: crypto.randomUUID(), ...data, done: false, created: new Date().toISOString() }), `Add: ${data.title}`);
});
$("#delete-btn").addEventListener("click", () => {
  const id = editingId, t = tasks.find((x) => x.id === id);
  taskDialog.close();
  save((all) => { const i = all.findIndex((y) => y.id === id); if (i >= 0) all.splice(i, 1); }, `Delete: ${t?.title || id}`);
});
let tagWasChecked = false;
$("#tag-picker").addEventListener("pointerdown", (e) => { const r = e.target.closest("label")?.querySelector("input"); tagWasChecked = !!r?.checked; });
$("#tag-picker").addEventListener("click", (e) => { const r = e.target.closest("label")?.querySelector("input"); if (r && tagWasChecked && e.target === r) { r.checked = false; tagWasChecked = false; } });
$("#cancel-btn").addEventListener("click", () => taskDialog.close());

// Tap outside a popup (on the dimmed backdrop) closes it without saving.
for (const d of [taskDialog, settingsDialog]) {
  let downOutside = false; // only when the press both starts and ends outside, so text-selection drags don't close it
  const outside = (e) => { const r = d.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  d.addEventListener("pointerdown", (e) => { downOutside = e.target === d && outside(e); });
  d.addEventListener("click", (e) => { if (downOutside && e.target === d && outside(e)) d.close(); downOutside = false; });
}
$("#add-btn").addEventListener("click", () => {
  if (!settings().token) return openSettings();
  // In a Day calendar, new tasks default to that day.
  openTask(null);
});

// ---------- settings ----------
function openSettings() {
  const s = settings();
  settingsForm.elements.repo.value = s.repo || "";
  settingsForm.elements.branch.value = s.branch;
  settingsForm.elements.token.value = s.token || "";
  settingsDialog.showModal();
}
$("#settings-btn").addEventListener("click", (e) => { e.preventDefault(); openSettings(); });
$("#settings-cancel").addEventListener("click", () => settingsDialog.close());
settingsForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const s = settingsForm.elements;
  localStorage.setItem(LS.repo, s.repo.value.trim());
  localStorage.setItem(LS.branch, s.branch.value.trim() || "main");
  localStorage.setItem(LS.token, s.token.value.trim());
  settingsDialog.close();
  refresh();
});

async function refresh() {
  if (!settings().token || !settings().repo) { setStatus("Tap Settings to connect your GitHub repo."); render(); return; }
  setStatus("Loading…");
  try { await load(); setStatus(""); }
  catch (e) { setStatus(`${e instanceof TypeError ? "Couldn't reach GitHub" : e.message}. Showing the last saved copy.`, true); }
  render();
}

tasks = JSON.parse(localStorage.getItem(LS.cache) || "[]");
render();
refresh();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !taskDialog.open) refresh(); });
setInterval(() => { if (!taskDialog.open) render(); }, 60_000); // move tasks into Overdue as time passes
