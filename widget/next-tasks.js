// Next Tasks — a Scriptable (free iOS app) Home Screen widget, made for black-and-white Home Screens.
// Reads the public tasks.json. Medium: 2 columns x 4 rows. Large: 2 x 9. Small: 4 rows.
// Tap a circle to tick that task (opens the task app, which saves it). Tap a title to open the app.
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
  const time = at ? at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "All day";
  const day = t.date === today ? "" : t.date === tomorrow ? "Tmrw " :
    new Date(`${t.date}T12:00`).toLocaleDateString(undefined, { weekday: "short" }) + " ";
  if (late) return { text: t.date < today ? `Late · ${new Date(`${t.date}T12:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : `Late · ${time}`, late };
  return { text: day + time, late };
}

const ink = Color.dynamic(Color.black(), Color.white());
const gray = Color.dynamic(new Color("#000000", 0.55), new Color("#FFFFFF", 0.6));
const fam = config.widgetFamily || "medium";
const [cols, rows] = fam === "small" ? [1, 4] : fam === "large" ? [2, 9] : [2, 4];

const w = new ListWidget();
w.backgroundColor = Color.dynamic(Color.white(), Color.black());
w.setPadding(12, 12, 12, 12);
w.url = APP;

function cell(parent, t) {
  const row = parent.addStack();
  row.centerAlignContent();
  row.spacing = 6;
  const box = row.addStack(); // the checkbox: its own tap target
  box.url = `${APP}#/done/${encodeURIComponent(t.id)}/${t.date}`;
  const icon = box.addImage(SFSymbol.named("circle").image);
  icon.imageSize = new Size(16, 16);
  icon.tintColor = ink;
  const words = row.addStack();
  words.layoutVertically();
  words.url = APP;
  const title = words.addText((t.tag ? t.tag + " " : "") + t.title);
  title.font = Font.semiboldSystemFont(13); title.textColor = ink; title.lineLimit = 1; // long titles end in …
  const { text, late } = when(t);
  const sub = words.addText((late ? "! " : "") + text);
  sub.font = late ? Font.boldSystemFont(11) : Font.systemFont(11);
  sub.textColor = late ? ink : gray; sub.lineLimit = 1;
  row.addSpacer();
}

if (!open.length) {
  const e = w.addText(tasks.length ? "All clear" : "Couldn't load tasks");
  e.font = Font.semiboldSystemFont(15); e.textColor = ink;
} else {
  const grid = w.addStack();
  grid.spacing = 10;
  // Equal columns: a medium/large widget is about 86% of the screen width.
  const colW = Math.floor((Device.screenSize().width * 0.86 - 24 - 10 * (cols - 1)) / cols);
  for (let c = 0; c < cols; c++) {
    const col = grid.addStack();
    col.layoutVertically();
    if (cols > 1) col.size = new Size(colW, 0);
    col.spacing = fam === "large" ? 9 : 5;
    for (const t of open.slice(c * rows, (c + 1) * rows)) cell(col, t);
    col.addSpacer();
  }
}
w.addSpacer();
w.refreshAfterDate = new Date(Date.now() + 15 * 60000);

if (config.runsInWidget) Script.setWidget(w);
else await w.presentMedium();
Script.complete();
