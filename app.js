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
const list = $("#list"), statusEl = $("#status");
const taskDialog = $("#task-dialog"), taskForm = $("#task-form");
const settingsDialog = $("#settings-dialog"), settingsForm = $("#settings-form");
let editingId = null;

function setStatus(msg, isError = false) {
  statusEl.hidden = !msg;
  statusEl.textContent = msg || "";
  statusEl.classList.toggle("error", isError);
}

function renderDesc(el, text) {
  for (const p of linkParts(text)) {
    if (p.href) {
      const a = document.createElement("a");
      a.href = p.href; a.textContent = p.text; a.target = "_blank"; a.rel = "noopener noreferrer";
      a.addEventListener("click", (e) => e.stopPropagation());
      el.append(a);
    } else el.append(document.createTextNode(p.text));
  }
}

function fmtWhen(t) {
  if (!t.date) return "";
  const d = new Date(`${t.date}T${t.time || "00:00"}:00`);
  const day = d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  return t.time ? `${day} · ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : day;
}

function render() {
  list.replaceChildren();
  const g = groupTasks(tasks);
  const names = { overdue: "Overdue", today: "Today", upcoming: "Upcoming", nodate: "No date" };
  for (const key of Object.keys(names)) {
    if (!g[key].length) continue;
    const sec = document.createElement("section");
    sec.className = `group ${key}`;
    const h = document.createElement("h2"); h.textContent = names[key]; sec.append(h);
    const card = document.createElement("div"); card.className = "card";
    for (const t of g[key]) card.append(taskRow(t));
    sec.append(card);
    list.append(sec);
  }
  if (!tasks.length) { const p = document.createElement("p"); p.className = "empty"; p.textContent = "No tasks yet."; list.append(p); }
}

function taskRow(t) {
  const row = document.createElement("article");
  row.className = "task" + (t.done ? " done" : "");
  const cb = document.createElement("input");
  cb.type = "checkbox"; cb.checked = !!t.done; cb.setAttribute("aria-label", "Completed");
  cb.addEventListener("change", () => save((all) => { const x = all.find((y) => y.id === t.id); if (x) x.done = cb.checked; }, `${cb.checked ? "Complete" : "Reopen"}: ${t.title}`));
  const body = document.createElement("div");
  body.className = "task-body";
  body.addEventListener("click", () => openTask(t));
  const title = document.createElement("div"); title.className = "task-title";
  if (t.tag) title.append(Object.assign(document.createElement("span"), { className: "task-tag", textContent: t.tag }));
  title.append(document.createTextNode(t.title));
  const meta = document.createElement("div"); meta.className = "task-meta";
  const when = fmtWhen(t);
  if (when) meta.append(Object.assign(document.createElement("span"), { className: "when", textContent: when }));
  body.append(title);
  if (meta.childNodes.length) body.append(meta);
  if (t.description) { const d = document.createElement("div"); d.className = "task-desc"; renderDesc(d, t.description); body.append(d); }
  row.append(cb, body);
  return row;
}

function openTask(t) {
  editingId = t ? t.id : null;
  taskForm.reset();
  $("#task-dialog-title").textContent = t ? "Edit task" : "New task";
  $("#delete-btn").hidden = !t;
  if (t) for (const k of ["title", "date", "time", "description"]) taskForm.elements[k].value = t[k] || "";
  for (const r of taskForm.elements.tag) r.checked = !!t && r.value === t.tag;
  $("#done-field").hidden = !t; // Completed only when editing
  taskForm.elements.done.checked = !!t?.done;
  taskDialog.showModal();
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
  const f = taskForm.elements;
  const data = {
    title: f.title.value.trim(), date: f.date.value || null, time: f.date.value ? f.time.value || null : null,
    tag: f.tag.value, description: f.description.value, done: f.done.checked,
  };
  data.dueAt = dueAt(data);
  if (!data.title) return;
  taskDialog.close();
  const id = editingId;
  if (id) save((all) => { const x = all.find((y) => y.id === id); if (x) Object.assign(x, data, { updated: new Date().toISOString() }); }, `Edit: ${data.title}`);
  else save((all) => all.push({ id: crypto.randomUUID(), ...data, created: new Date().toISOString() }), `Add: ${data.title}`);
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
$("#add-btn").addEventListener("click", () => (settings().token ? openTask(null) : openSettings()));

function openSettings() {
  const s = settings();
  settingsForm.elements.repo.value = s.repo || "";
  settingsForm.elements.branch.value = s.branch;
  settingsForm.elements.token.value = s.token || "";
  settingsDialog.showModal();
}
$("#settings-btn").addEventListener("click", openSettings);
$("#settings-cancel").addEventListener("click", () => settingsDialog.close());
settingsForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const f = settingsForm.elements;
  localStorage.setItem(LS.repo, f.repo.value.trim());
  localStorage.setItem(LS.branch, f.branch.value.trim() || "main");
  localStorage.setItem(LS.token, f.token.value.trim());
  settingsDialog.close();
  refresh();
});

async function refresh() {
  if (!settings().token || !settings().repo) { setStatus("Open Settings (⚙︎) to connect your GitHub repo."); render(); return; }
  setStatus("Loading…");
  try { await load(); setStatus(""); }
  catch (e) { setStatus(`${e instanceof TypeError ? "Couldn't reach GitHub" : e.message}. Showing the last saved copy.`, true); }
  render();
}

tasks = JSON.parse(localStorage.getItem(LS.cache) || "[]");
render();
refresh();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !taskDialog.open) refresh(); });
setInterval(render, 60_000); // move tasks into Overdue as time passes
