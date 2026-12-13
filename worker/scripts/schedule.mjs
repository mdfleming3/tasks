// Usage: node scripts/schedule.mjs <preset> [--local]
//   short                 +3, +10, +20 min
//   burst [min=3]         5 reminders at the same minute
//   recovery [min=3]      2 reminders at +min and +min+1
//   overnight HH:MM,...   local clock times (next occurrence), e.g. 23:30,01:15,03:40,05:50,07:00
//   at +M,+M,...          custom offsets in minutes
// Replaces the "reminders" key in KV.
import { execFileSync } from "node:child_process";
const [preset, arg] = process.argv.slice(2);
const local = process.argv.includes("--local");
const now = new Date();
const minute = (d) => { d.setSeconds(0, 0); return d; };
const plus = (m) => minute(new Date(now.getTime() + m * 60_000));
const tag = now.toISOString().slice(5, 16).replace(/[-:T]/g, "");
let times = [];
if (preset === "short") times = [3, 10, 20].map(plus);
else if (preset === "burst") times = Array(5).fill(plus(Number(arg || 3)));
else if (preset === "recovery") times = [Number(arg || 3), Number(arg || 3) + 1].map(plus);
else if (preset === "at") times = arg.split(",").map((s) => plus(Number(s)));
else if (preset === "overnight") times = arg.split(",").map((hm) => {
  const [h, m] = hm.split(":").map(Number);
  const d = new Date(now); d.setHours(h, m, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
});
else { console.error("preset: short | burst | recovery | overnight HH:MM,... | at +M,..."); process.exit(1); }
const reminders = times.map((d, i) => ({
  id: `${preset}-${tag}-${i + 1}`,
  title: `${preset} #${i + 1} @ ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
  description: `Test reminder ${i + 1}/${times.length}. Link: https://ntfy.sh/docs/`,
  due: d.toISOString(),
}));
execFileSync("npx", ["wrangler", "kv", "key", "put", "--binding", "KV", local ? "--local" : "--remote", "reminders", JSON.stringify(reminders)], { stdio: "inherit" });
console.table(reminders.map(({ id, due }) => ({ id, due, local: new Date(due).toLocaleString() })));
