// Next Tasks — a Scriptable (free iOS app) Home Screen widget.
// Reads the public tasks.json and shows the next due tasks. Tap it to open the task app.
const URL = "https://raw.githubusercontent.com/mdfleming3/tasks/main/data/tasks.json";
const APP = "https://mdfleming3.github.io/tasks/";

let tasks = [];
try { tasks = await new Request(URL).loadJSON(); } catch (e) {}
const open = (Array.isArray(tasks) ? tasks : [])
  .filter((t) => !t.done && /^\d{4}-\d{2}-\d{2}$/.test(t.date || ""))
  .sort((a, b) => a.date.localeCompare(b.date) || (a.time || "99").localeCompare(b.time || "99"));

const now = new Date();
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = ymd(now), tomorrow = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
function when(t) {
  const at = t.time ? new Date(`${t.date}T${t.time}`) : null;
  const late = at ? at < now : t.date < today;
  const day = t.date === today ? "Today" : t.date === tomorrow ? "Tomorrow"
    : new Date(`${t.date}T12:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const time = at ? at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "All day";
  return { text: (late ? "Late · " : "") + `${day} · ${time}`, late };
}

const ink = Color.dynamic(new Color("#1D1045"), new Color("#F1ECFF"));
const gray = Color.dynamic(new Color("#1D1045", 0.7), new Color("#F1ECFF", 0.7));
const red = Color.dynamic(new Color("#A3160B"), new Color("#FFB4A8"));

const fam = config.widgetFamily || "large";
const count = fam === "small" ? 2 : fam === "medium" ? 3 : 5;
const w = new ListWidget();
w.backgroundColor = Color.dynamic(new Color("#D7CAFF"), new Color("#261A5C"));
w.url = APP;
const head = w.addText("Next tasks");
head.font = Font.semiboldSystemFont(15); head.textColor = ink;
w.addSpacer(6);

if (!open.length) {
  const e = w.addText(tasks.length ? "All clear" : "Couldn't load tasks");
  e.font = Font.systemFont(13); e.textColor = gray;
}
for (const t of open.slice(0, count)) {
  const { text, late } = when(t);
  const title = w.addText((t.tag ? t.tag + " " : "") + t.title);
  title.font = Font.semiboldSystemFont(13); title.textColor = ink; title.lineLimit = 1;
  const sub = w.addText(text);
  sub.font = Font.systemFont(12); sub.textColor = late ? red : gray; sub.lineLimit = 1;
  w.addSpacer(fam === "large" ? 8 : 3);
}
w.addSpacer();
w.refreshAfterDate = new Date(Date.now() + 15 * 60000);

if (config.runsInWidget) Script.setWidget(w);
else await w.presentLarge();
Script.complete();
