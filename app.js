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
    pruneArchive(next); // completed tasks older than 14 days are deleted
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
const VIEWS = ["list", "calendar"];
let editingId = null;
let cal = JSON.parse(localStorage.getItem("tasks.cal") || "null") || { mode: "week", anchor: ymd(new Date()) };
if (!["day", "3day", "week"].includes(cal.mode)) cal.mode = "week"; // Month view was removed
const phone = matchMedia("(max-width: 599px)"); // phones get 3-Day only
const calMode = () => (phone.matches && cal.mode === "week" ? "3day" : cal.mode); // no Week on phones

function setStatus(msg, isError = false) {
  statusEl.hidden = !msg;
  statusEl.textContent = msg || "";
  statusEl.classList.toggle("error", isError);
}

function renderDesc(target, text) {
  for (const p of linkParts(text)) {
    if (p.href) {
      const web = /^https?:/.test(p.href);
      const a = el("a", { href: p.href, textContent: p.text, ...(web ? { target: "_blank", rel: "noopener noreferrer" } : {}) });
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
  const row = el("article", { className: "task" + (t.done ? " done" : "") + (t.high && !t.done ? " high" : "") });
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

// Tick a later date of a repeating task: that date goes to the Archive and the series skips it.
function completeOccurrence(t, d) {
  save((all) => {
    const x = all.find((y) => y.id === t.id);
    if (!x?.repeat) return;
    x.repeat = { ...x.repeat, skip: [...new Set([...(x.repeat.skip || []), d])] };
    const { repeat, ...occurrence } = x;
    const done = { ...occurrence, date: d, id: crypto.randomUUID(), seriesId: x.id, occ: d, done: true, completedAt: new Date().toISOString() };
    done.dueAt = dueAt(done);
    all.push(done);
  }, `Complete: ${t.title} (${d})`);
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
  return VIEWS.includes(v) ? v : "list";
}

let lastView = null;
function render() {
  const view = currentView();
  if (view === "calendar" && lastView !== "calendar") gridScroll = null; // opening the calendar scrolls to your tasks
  lastView = view;
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  document.querySelectorAll(".tabs a[data-view]").forEach((a) => a.classList.toggle("on", a.dataset.view === view));
  ({ list: renderList, calendar: renderCalendar })[view]();
}

function renderList() {
  const root = $("#view-list");
  root.replaceChildren();
  const g = groupTasks(tasks);
  const names = { overdue: "Overdue", today: "Today", upcoming: "Upcoming", nodate: "No date" };
  for (const key of Object.keys(names)) {
    if (!g[key].length) continue;
    const card = el("div", { className: "card" }, ...g[key].map((t) => taskRow(t)));
    if (key === "nodate") { root.append(el("section", { className: `group ${key}` }, el("h2", { textContent: names[key] }), card)); continue; }
    root.append(collapsible(key, names[key], g[key].length, card, `tasks.${key}Closed`, false));
  }
  if (!root.childNodes.length) root.append(el("p", { className: "empty", textContent: "Nothing to do. Tap + to add a task." }));
  const done = archived(tasks);
  if (done.length) {
    const when = (t) => (t.completedAt ? `Completed ${fmtDay(ymd(new Date(t.completedAt)))}` : "Completed");
    const card = el("div", { className: "card" }, ...done.map((t) => taskRow(t, when(t))));
    root.append(collapsible("archive", "Archive", done.length, card, "tasks.archiveClosed", true));
  }
}

// A section whose heading folds it away; remembers its state. key: localStorage, "1" = closed.
function collapsible(cls, name, count, card, key, closedByDefault) {
  const saved = localStorage.getItem(key);
  const closed = saved === null ? closedByDefault : saved === "1";
  const toggle = el("button", { type: "button", className: "group-toggle" + (closed ? " closed" : ""), textContent: `${name} · ${count}` });
  toggle.setAttribute("aria-expanded", String(!closed));
  toggle.addEventListener("click", () => { localStorage.setItem(key, closed ? "0" : "1"); render(); });
  card.hidden = closed;
  return el("section", { className: `group ${cls}` }, el("h2", {}, toggle), card);
}

function renderCalendar() {
  localStorage.setItem("tasks.cal", JSON.stringify(cal));
  document.querySelectorAll("#cal-modes button").forEach((b) => b.classList.toggle("on", b.dataset.mode === calMode()));
  const days = calendarDays(calMode(), cal.anchor);
  const today = ymd(new Date());
  const title = days.length === 1 ? fmtDay(days[0], { weekday: "long", month: "short", day: "numeric" })
    : `${fmtDay(days[0], { month: "short", day: "numeric" })} – ${fmtDay(days.at(-1), { month: "short", day: "numeric" })}`;
  $("#cal-title").textContent = title;
  const body = $("#cal-body");
  body.replaceChildren();

  renderTimeGrid(body, days, today);
}

// ---------- time grid (3-Day, Week) ----------
const HOUR_PX = 64, SNAP = 15, DAY_START = 6 * 60, DAY_END = 23 * 60; // 6 AM - 11 PM, 16px per 15 min
const minToY = (m) => ((Math.min(Math.max(m, DAY_START), DAY_END - SNAP) - DAY_START) / 60) * HOUR_PX;
const yToMin = (y) => snapMin(DAY_START + (y / HOUR_PX) * 60, SNAP, DAY_START, DAY_END);
let gridScroll = null; // keep the scroll position across re-renders
function renderTimeGrid(body, days, today) {
  const cols = `3.4rem repeat(${days.length}, minmax(0, 1fr))`;
  const row = (cls) => { const r = el("div", { className: cls }); r.style.gridTemplateColumns = cols; return r; };
  const head = row("tg-head"), allday = row("tg-allday"), grid = row("tg-grid");
  head.append(el("div"));
  allday.append(el("div", { className: "tg-label", textContent: "all-day" }));
  const gutter = el("div", { className: "tg-gutter" });
  for (let h = DAY_START / 60 + 1; h < DAY_END / 60; h++) {
    const lab = el("div", { className: "tg-hour", textContent: new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" }) });
    lab.style.top = minToY(h * 60) + "px";
    gutter.append(lab);
  }
  grid.append(gutter);
  grid.style.height = ((DAY_END - DAY_START) / 60) * HOUR_PX + "px";
  let earliest = 24 * 60;
  for (const d of days) {
    const items = tasksOn(tasks, d);
    head.append(el("div", { className: "tg-day" + (d === today ? " today" : "") },
      el("span", { className: "tg-dow", textContent: fmtDay(d, { weekday: "short" }) }), el("span", { className: "tg-num", textContent: String(+d.slice(8)) })));
    const cell = el("div", { className: "tg-allday-cell" });
    cell.dataset.date = d;
    cell.addEventListener("click", (e) => { if (e.target === cell) openTask(null, { date: d }); });
    for (const t of items.filter((t) => !t.time)) cell.append(gridEvent(t, d));
    allday.append(cell);
    const col = el("div", { className: "tg-col" + (d === today ? " today" : "") });
    col.dataset.date = d;
    col.addEventListener("click", (e) => {
      if (e.target !== col) return; // a task was tapped, not empty space
      const mins = yToMin(e.clientY - col.getBoundingClientRect().top - 8); // centre of the tapped 15-min row
      openTask(null, { date: d, time: fromMin(mins) });
    });
    for (const { item, lane, lanes } of layoutLanes(items.filter((t) => t.time).map((t) => ({ t, start: toMin(t.time), len: dur(t) })), SNAP)) {
      const ev = gridEvent(item.t, d);
      ev.style.top = minToY(item.start) + "px";
      ev.style.height = (Math.min(item.len, DAY_END - item.start) / 60) * HOUR_PX + "px";
      ev.style.left = `calc(${(lane / lanes) * 100}% + 2px)`;
      ev.style.width = `calc(${100 / lanes}% - 4px)`;
      col.append(ev);
      earliest = Math.min(earliest, item.start);
    }
    if (d === today) {
      const now = new Date(), line = el("div", { className: "tg-now" });
      const nm = now.getHours() * 60 + now.getMinutes();
      line.style.top = ((nm - DAY_START) / 60) * HOUR_PX + "px";
      line.hidden = nm < DAY_START || nm > DAY_END;
      col.append(line);
    }
    grid.append(col);
  }
  const scroll = el("div", { className: "tg-scroll" }, grid);
  scroll.addEventListener("scroll", () => { if (scroll.clientHeight) gridScroll = scroll.scrollTop; });
  body.append(el("div", { className: "tg" }, head, allday, scroll));
  scroll.scrollTop = gridScroll ?? minToY(Math.min(earliest, 8 * 60) - 60);
}

const dur = (t) => t.dur || 15;
const fmtDur = (m) => (m >= 60 ? `${Math.floor(m / 60)} hr` + (m % 60 ? ` ${m % 60} min` : "") : `${m} min`);

function gridEvent(t, d) {
  // overdue: this is the task's pending date (not a later repeat) and its time (or day, if all-day) has passed
  const late = d === t.date && (t.time ? new Date(`${d}T${t.time}`) < new Date() : d < ymd(new Date()));
  const ev = el("div", { className: "tg-ev" + (t.time ? "" : " untimed") + (t.time && dur(t) > 15 ? " tall" : "") + (t.high ? " high" : "") + (late ? " overdue" : "") });
  const cb = el("input", { type: "checkbox", className: "tg-cb" });
  cb.setAttribute("aria-label", `Complete ${t.title}`);
  cb.addEventListener("pointerdown", (e) => e.stopPropagation()); // a tick isn't a drag
  cb.addEventListener("click", (e) => e.stopPropagation());
  cb.addEventListener("change", () => (t.repeat && d !== t.date ? completeOccurrence(t, d) : setDone(t, true)));
  ev.append(cb);
  ev.append(el("span", { className: "tg-ev-title", textContent: (t.tag ? t.tag + " " : "") + t.title }));
  if (t.time) ev.append(el("span", { className: "tg-ev-time", textContent: fmtTime(t.time) }));
  if (t.repeat) ev.title = "↻ " + repeatLabel(t.repeat);
  ev.addEventListener("pointerdown", (e) => startDrag(e, ev, t, d));
  if (t.time) {
    const h = el("div", { className: "tg-resize" });
    h.addEventListener("pointerdown", (e) => startResize(e, ev, t, d));
    ev.append(h);
  }
  return ev;
}

// Drag a block's bottom edge to change its length, in 15-min steps (to the end of the day).
function startResize(e, ev, t, d) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const h = e.currentTarget;
  h.setPointerCapture(e.pointerId);
  const sy = e.clientY, start = dur(t);
  let len = start;
  ev.classList.add("resizing");
  const move = (m) => {
    const raw = start + ((m.clientY - sy) / HOUR_PX) * 60;
    len = Math.max(15, Math.min(DAY_END - toMin(t.time), Math.round(raw / 15) * 15));
    ev.style.height = (len / 60) * HOUR_PX + "px";
    ev.classList.toggle("tall", len > 15);
  };
  const up = () => {
    h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up);
    ev.classList.remove("resizing");
    if (len !== start) moveTask(t, d, d, t.time, len); else render();
  };
  h.addEventListener("pointermove", move); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
}

// Drag a task to another time or day (snaps to 15 min); drop on the all-day row to clear its time.
// A plain tap opens it. Moving one date of a repeating task moves only that date.
function startDrag(e, ev, t, d) {
  if (e.button !== 0) return;
  e.preventDefault();
  ev.setPointerCapture(e.pointerId);
  const sx = e.clientX, sy = e.clientY, r0 = ev.getBoundingClientRect();
  const grabY = t.time ? sy - r0.top : 8;
  const ghost = el("div", { className: "tg-ev tg-ghost" });
  let moving = false, drop = null;
  const scroll = document.querySelector(".tg-scroll");
  const at = (x, y) => {
    const hit = (sel) => [...document.querySelectorAll(sel)].find((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom; });
    const cell = hit(".tg-allday-cell");
    if (cell) return { date: cell.dataset.date, time: null, node: cell };
    const sr = scroll.getBoundingClientRect();
    const col = hit(".tg-col") || (y >= sr.top && [...document.querySelectorAll(".tg-col")].find((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x < r.right; }));
    if (!col) return null;
    const mins = yToMin(y - grabY - col.getBoundingClientRect().top);
    return { date: col.dataset.date, time: fromMin(mins), node: col, mins };
  };
  const move = (m) => {
    if (!moving && Math.hypot(m.clientX - sx, m.clientY - sy) < 5) return;
    if (!moving) { moving = true; ev.classList.add("dragging"); }
    const sr = scroll.getBoundingClientRect(); // auto-scroll near the edges
    if (m.clientY > sr.bottom - 30) scroll.scrollTop += 12; else if (m.clientY < sr.top + 30 && m.clientY > sr.top) scroll.scrollTop -= 12;
    drop = at(m.clientX, m.clientY);
    if (!drop) return ghost.remove();
    ghost.textContent = drop.time ? fmtTime(drop.time) : "all-day";
    ghost.classList.toggle("untimed", !drop.time);
    ghost.style.top = drop.time ? minToY(drop.mins) + "px" : "";
    ghost.style.height = drop.time ? (dur(t) / 60) * HOUR_PX + "px" : "";
    if (ghost.parentNode !== drop.node) drop.node.append(ghost);
  };
  const up = () => {
    ev.removeEventListener("pointermove", move);
    ev.removeEventListener("pointerup", up);
    ev.removeEventListener("pointercancel", cancel);
    ghost.remove();
    ev.classList.remove("dragging");
    if (!moving) return openTask(t, {}, t.repeat ? d : null);
    if (drop) moveTask(t, d, drop.date, drop.time);
  };
  const cancel = () => { moving = false; drop = null; ghost.remove(); ev.classList.remove("dragging"); ev.removeEventListener("pointermove", move); ev.removeEventListener("pointerup", up); };
  ev.addEventListener("pointermove", move);
  ev.addEventListener("pointerup", up);
  ev.addEventListener("pointercancel", cancel);
}

const moveDialog = $("#move-dialog");
function askMove(t, date, time, len) {
  $("#move-text").textContent = len ? `Make “${t.title}” ${fmtDur(len)}?` : `Move “${t.title}” to ${fmtDay(date)}${time ? " at " + fmtTime(time) : " (all-day)"}?`;
  moveDialog.showModal();
  return new Promise((done) => {
    const pick = (e) => { const b = e.target.closest("[data-move]"); if (!b) return; moveDialog.close(); finish(b.dataset.move); };
    const finish = (v) => { moveDialog.removeEventListener("click", pick); moveDialog.removeEventListener("close", onClose); done(v); };
    const onClose = () => finish("");
    moveDialog.addEventListener("click", pick);
    moveDialog.addEventListener("close", onClose);
  });
}

async function moveTask(t, from, date, time, len = dur(t)) {
  const resize = len !== dur(t);
  if (date === from && (time || null) === (t.time || null) && !resize) return;
  const label = resize ? fmtDur(len) : `${fmtDay(date)}${time ? " " + time : ""}`;
  if (t.repeat) {
    const which = await askMove(t, date, time, resize && len);
    if (!which) return render();
    if (which === "all") return moveSeries(t, from, date, time, len);
    const data = { date, time, dur: len, repeat: null };
    data.dueAt = dueAt(data);
    return saveOccurrence(t.id, from, data);
  }
  save((all) => {
    const x = all.find((y) => y.id === t.id);
    if (!x) return;
    Object.assign(x, { date, time, dur: len, updated: new Date().toISOString() });
    x.dueAt = dueAt(x);
  }, `${resize ? "Resize" : "Move"}: ${t.title} → ${label}`);
}

window.addEventListener("hashchange", render);
phone.addEventListener("change", render);
$("#cal-modes").addEventListener("click", (e) => { const m = e.target.dataset.mode; if (m) { cal.mode = m; render(); } });
$("#cal-prev").addEventListener("click", () => { cal.anchor = shiftAnchor(calMode(), cal.anchor, -1); render(); });
$("#cal-next").addEventListener("click", () => { cal.anchor = shiftAnchor(calMode(), cal.anchor, 1); render(); });
const goto = $("#cal-goto");
goto.addEventListener("click", () => { try { goto.showPicker(); } catch {} });
goto.addEventListener("change", () => { if (goto.value) { cal.anchor = goto.value; gridScroll = null; render(); } goto.value = ""; });
$("#cal-today").addEventListener("click", () => { cal.anchor = ymd(new Date()); render(); });

// ---------- task sheet ----------
const f = taskForm.elements;
function syncChips() {
  const today = ymd(new Date());
  document.querySelectorAll("#date-chips [data-date]").forEach((b) => b.classList.toggle("on", b.dataset.date === "" ? !f.date.value : f.date.value === addDays(today, Number(b.dataset.date))));
  document.querySelectorAll("#time-chips [data-time]").forEach((b) => b.classList.toggle("on", b.dataset.time === f.time.value));
  document.querySelectorAll("#dur-chips [data-dur]").forEach((b) => b.classList.toggle("on", b.dataset.dur === f.dur.value));
  $("#dur-row").hidden = !f.time.value; // length only matters for timed tasks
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
  if (keep && editingRepeat.skip?.length) r.skip = editingRepeat.skip.slice();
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
$("#dur-chips").addEventListener("click", (e) => {
  const v = e.target.dataset.dur;
  if (v) { f.dur.value = v; syncChips(); }
});
f.dur.addEventListener("input", syncChips);
f.date.addEventListener("input", syncChips);
f.time.addEventListener("input", syncChips);

// occ: which date of a repeating task was tapped (defaults to its next pending date).
let editingOcc = null;
function openTask(t, defaults = {}, occ = null) {
  editingId = t ? t.id : null;
  editingOcc = t?.repeat ? occ || t.date : null;
  taskForm.reset();
  $("#delete-btn").hidden = !t;
  $("#save-one-btn").hidden = !editingOcc;
  $("#save-btn").textContent = editingOcc ? "Save all" : "Save";
  const src = t ? { ...t, date: editingOcc || t.date } : defaults;
  for (const k of ["title", "date", "time", "description"]) f[k].value = src[k] || "";
  f.dur.value = String(dur(src));
  for (const r of f.tag) r.checked = !!t && r.value === t.tag;
  setPrio(!!t?.high);
  editingRepeat = t?.repeat || null;
  f.repeat.value = editingRepeat?.kind || "";
  f.every.value = editingRepeat?.every || 3;
  repeatDays = editingRepeat?.days?.slice() || [];
  syncChips();
  taskDialog.showModal(); // focus starts on an empty spot (autofocus), so phones don't pop the keyboard
  if (phone.matches) { if (document.activeElement?.matches("input, textarea")) document.activeElement.blur(); }
  else if (!t) f.title.focus();
}

async function save(fn, message) {
  if (!settings().token || !settings().repo) { render(); openSettings(); return; }
  setStatus("Saving…");
  const real = tasks, preview = structuredClone(tasks); // show the change right away; GitHub catches up
  fn(preview); tasks = preview; render(); tasks = real;
  try { await mutate(fn, message); setStatus(""); }
  catch (e) { setStatus(e instanceof TypeError ? "Couldn't reach GitHub. Your change wasn't saved." : e.message, true); }
  render();
}

let prio = false;
const prioBtn = $("#prio-btn");
function setPrio(on) { prio = on; prioBtn.classList.toggle("on", on); prioBtn.setAttribute("aria-pressed", String(on)); }
prioBtn.addEventListener("click", () => setPrio(!prio));

function formData() {
  const data = {
    title: f.title.value.trim(), date: f.date.value || null, time: f.date.value ? f.time.value || null : null,
    tag: f.tag.value, description: f.description.value, high: prio, dur: Math.max(5, Math.round(Number(f.dur.value) || 15)),
  };
  data.repeat = ruleFromForm();
  if (data.repeat?.kind === "multi" && !data.repeat.days.length) { syncRepeat(); return; }
  if (data.repeat) data.date = nextOccurrence(data.repeat, data.date);
  data.tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  data.dueAt = dueAt(data);
  return data.title ? data : null;
}

taskForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const series = editingOcc && tasks.find((y) => y.id === editingId);
  // "Save all" from a later occurrence: keep the series' own next date unless the date was changed
  if (series && f.date.value === editingOcc && f.repeat.value === series.repeat.kind) f.date.value = series.date;
  const data = formData();
  if (!data) return;
  taskDialog.close();
  const id = editingId;
  if (id) {
    save((all) => {
      const x = all.find((y) => y.id === id);
      if (x) Object.assign(x, data, { updated: new Date().toISOString() });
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

// Move a whole series: new time for every date; a day change shifts the pattern by the same number of days
// (e.g. every Monday -> every Tuesday). Daily, weekday and weekend series only change their time.
function moveSeries(t, from, date, time, len = dur(t)) {
  const delta = Math.round((parseYmd(date) - parseYmd(from)) / 864e5);
  save((all) => {
    const x = all.find((y) => y.id === t.id);
    if (!x?.repeat) return;
    const r = { ...x.repeat };
    const fixed = ["daily", "weekdays", "weekends"].includes(r.kind);
    if (delta && !fixed) {
      r.anchor = addDays(r.anchor, delta);
      if (r.days) r.days = r.days.map((d) => (((d + delta) % 7) + 7) % 7).sort();
      delete r.skip; // skipped dates belonged to the old pattern
    }
    x.repeat = r;
    x.time = time;
    x.dur = len;
    x.date = nextOccurrence(r, delta && !fixed ? addDays(x.date, delta) : x.date);
    x.dueAt = dueAt(x);
    x.updated = new Date().toISOString();
  }, `Move all: ${t.title} → ${time || "all-day"}${delta ? ` (${delta > 0 ? "+" : ""}${delta}d)` : ""}`);
}

// "Save this one": the tapped occurrence becomes its own task; the series skips that date.
$("#save-one-btn").addEventListener("click", () => {
  if (!f.title.value.trim()) return taskForm.reportValidity();
  f.repeat.value = "";
  const data = formData();
  if (!data) return;
  const id = editingId, occ = editingOcc;
  taskDialog.close();
  saveOccurrence(id, occ, data);
});
function saveOccurrence(seriesId, occ, data) {
  save((all) => {
    const x = all.find((y) => y.id === seriesId);
    if (!x?.repeat) return;
    x.repeat = { ...x.repeat, skip: [...new Set([...(x.repeat.skip || []), occ])].filter((d) => d >= addDays(x.date, -1)) };
    if (x.date === occ) { x.date = nextOccurrence(x.repeat, addDays(occ, 1)); x.dueAt = dueAt(x); }
    const { repeat, ...base } = x;
    all.push({ ...base, ...data, repeat: null, id: crypto.randomUUID(), seriesId, occ, done: false, created: new Date().toISOString() });
  }, `Edit one: ${data.title || tasks.find((y) => y.id === seriesId)?.title} (${occ})`);
}

// Tap outside a popup (on the dimmed backdrop) closes it without saving.
for (const d of [taskDialog, settingsDialog, $("#move-dialog")]) {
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
  catch (e) { setStatus(`${e instanceof TypeError ? "Couldn't reach GitHub" : e.message}. Showing the last saved copy.`, true); render(); return; }
  render();
  doneFromLink();
}

// Widget checkbox: #/done/<id>/<date> ticks that task once (only while that date is still its pending one), then shows the list.
function doneFromLink() {
  const m = location.hash.match(/^#\/done\/([^/]+)\/(\d{4}-\d{2}-\d{2})$/);
  if (!m) return;
  history.replaceState(null, "", "#/list");
  const t = tasks.find((x) => x.id === decodeURIComponent(m[1]));
  if (!t || t.done || t.date !== m[2]) return setStatus(t ? `Already done: ${t.title}` : "That task is gone.");
  setDone(t, true);
}

tasks = JSON.parse(localStorage.getItem(LS.cache) || "[]");
render();
refresh();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !taskDialog.open) refresh(); });
setInterval(() => { if (!taskDialog.open && !document.querySelector(".dragging")) render(); }, 60_000); // move tasks into Overdue as time passes
