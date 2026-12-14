// Phase 1 notification spike: cron every minute -> Telegram bot (secrets TG_TOKEN, TG_CHAT).
// Reminders live in KV key "reminders" (set by scripts/schedule.mjs), not in the repo.
// Sent-state: KV "sent:<id>". Log: KV "log" (JSON array, newest last).

import lib from "../../lib.js";

const WINDOW_MS = 60_000;
const CATCHUP_MS = 24 * 3600_000; // look back this far for missed reminders
const SETTLE_MS = 120_000; // only catch up reminders older than this (avoids KV lag duplicates)
const LOG_MAX = 500;
const MAX_ATTEMPTS = 3; // then give up and log it as failed for good

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(run(env, event.scheduledTime));
  },

  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/log") {
      const log = (await env.KV.get("log", "json")) || [];
      return json(log);
    }
    if (url.pathname === "/reminders") {
      return json((await env.KV.get("reminders", "json")) || []);
    }
    return new Response("GET /log or /reminders\n", { status: 404 });
  },
};

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each run (cron starts ~10-30 s into the minute) also takes the reminders due at the start of the NEXT minute:
// it claims them in KV right away, waits until the exact second (waiting costs no CPU), then sends.
// The next run sees the claim and skips them; if a send fails, the claim is dropped so that run retries.
export async function run(env, scheduledTime, fetchImpl = fetch, { now = Date.now, sleep = realSleep } = {}) {
  const runAt = now();
  const testReminders = (await env.KV.get("reminders", "json")) || []; // Phase 1 spike list; delete the key after the spike
  let ghError = null; // a GitHub outage must not block other reminders
  const reminders = testReminders.concat(await taskReminders(env, fetchImpl, scheduledTime).catch((e) => ((ghError = String(e)), [])));
  const sent = [];
  const failed = [];

  const ahead = [];
  for (const r of reminders) {
    const due = Date.parse(r.due);
    if (!(due > scheduledTime && due <= scheduledTime + WINDOW_MS)) continue;
    if (await env.KV.get(`sent:${r.id}`)) continue;
    await env.KV.put(`sent:${r.id}`, "claimed", { expirationTtl: 7 * 86400 });
    ahead.push({ r, due });
  }

  for (const r of reminders) {
    const due = Date.parse(r.due);
    if (Number.isNaN(due) || due > scheduledTime) continue;
    const inWindow = due > scheduledTime - WINDOW_MS;
    const catchUp = !inWindow && due > scheduledTime - CATCHUP_MS && due <= scheduledTime - SETTLE_MS;
    if (!inWindow && !catchUp) continue;
    if (await env.KV.get(`sent:${r.id}`)) continue;
    const attempts = Number((await env.KV.get(`fail:${r.id}`)) || 0);

    const sendAt = now();
    const late = sendAt - due > WINDOW_MS;
    const { ok, error } = await sendTelegram(env, r, due, sendAt, late, fetchImpl);
    const rec = { id: r.id, title: r.title, due: r.due, sentAt: new Date(sendAt).toISOString(), delayMs: sendAt - due, late };
    if (error) rec.error = error;
    if (ok) {
      await env.KV.put(`sent:${r.id}`, rec.sentAt, { expirationTtl: 7 * 86400 });
      sent.push(rec);
    } else {
      rec.attempt = attempts + 1;
      if (rec.attempt >= MAX_ATTEMPTS) {
        rec.gaveUp = true;
        await env.KV.put(`sent:${r.id}`, "gave-up", { expirationTtl: 7 * 86400 });
      } else {
        await env.KV.put(`fail:${r.id}`, String(rec.attempt), { expirationTtl: 86400 });
      }
      failed.push(rec);
    }
  }

  ahead.sort((a, b) => a.due - b.due);
  for (const { r, due } of ahead) {
    const wait = due - now();
    if (wait > 0) await sleep(wait);
    const sendAt = now();
    const { ok, error } = await sendTelegram(env, r, due, sendAt, false, fetchImpl);
    const rec = { id: r.id, title: r.title, due: r.due, sentAt: new Date(sendAt).toISOString(), delayMs: sendAt - due, late: false, early: true };
    if (ok) {
      await env.KV.put(`sent:${r.id}`, rec.sentAt, { expirationTtl: 7 * 86400 });
      sent.push(rec);
    } else {
      rec.error = error;
      await env.KV.delete(`sent:${r.id}`); // let the next run retry it
      failed.push(rec);
    }
  }

  // Log only runs that did something: KV free tier allows 1,000 writes/day (a write per minute is 1,440).
  if (sent.length || failed.length) {
    const log = (await env.KV.get("log", "json")) || [];
    log.push({ runAt: new Date(runAt).toISOString(), scheduledTime: new Date(scheduledTime).toISOString(), sent, failed, ...(ghError ? { ghError } : {}) });
    await env.KV.put("log", JSON.stringify(log.slice(-LOG_MAX)));
  }
  await watchGitHub(env, ghError, scheduledTime, fetchImpl);
  return { sent, failed };
}

// If GitHub stays unreadable for 10+ minutes (e.g. the token expired or was revoked), say so in Telegram,
// at most once a day, instead of failing silently. Short GitHub blips are ignored.
const GH_ALERT_AFTER_MS = 10 * 60_000;
async function watchGitHub(env, ghError, nowMs, fetchImpl) {
  if (!env.GH_REPO) return;
  const since = await env.KV.get("gh-fail-since");
  if (!ghError) {
    if (since) await env.KV.delete("gh-fail-since");
    return;
  }
  if (!since) return env.KV.put("gh-fail-since", String(nowMs));
  if (nowMs - Number(since) < GH_ALERT_AFTER_MS || (await env.KV.get("gh-alerted"))) return;
  const auth = /\b(401|403|404)\b/.test(ghError);
  const text = `⚠️ Task reminders are paused: the Worker can't read tasks.json (${ghError}).\n\n`
    + (auth ? "The GitHub token has probably expired or lost access. Make a new read-only token for mdfleming3/tasks, then in the task-app/worker folder run:\nnpx wrangler secret put GH_TOKEN"
            : "GitHub may be down; this usually fixes itself.");
  const res = await fetchImpl(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: env.TG_CHAT, text }),
  }).catch(() => null);
  if (res?.ok) await env.KV.put("gh-alerted", String(nowMs), { expirationTtl: 86400 });
}

// Open tasks with a due time (date + time). Editing the time re-arms (new id).
export async function taskReminders(env, fetchImpl = fetch, nowMs = Date.now()) {
  if (!env.GH_REPO) return [];
  const url = `https://api.github.com/repos/${env.GH_REPO}/contents/data/tasks.json?ref=${env.GH_BRANCH || "main"}`;
  const headers = { Accept: "application/vnd.github.raw+json", "User-Agent": "task-notify-worker", "X-GitHub-Api-Version": "2022-11-28" };
  if (env.GH_TOKEN) headers.Authorization = `Bearer ${env.GH_TOKEN}`;
  const res = await fetchImpl(url, { headers });
  if (!res.ok) throw new Error(`tasks.json fetch failed: ${res.status}`);
  const tasks = await res.json();
  return tasksToReminders(tasks, nowMs);
}

// Every open task with a date and time notifies. A repeating task notifies on each occurrence
// in the last day (so missed runs catch up), from its pending date on, even if earlier ones weren't checked off.
export function tasksToReminders(tasks, nowMs) {
  const out = [];
  for (const t of tasks) {
    if (t.done || !t.date || !t.time) continue;
    const base = { title: (t.tag ? t.tag + " " : "") + t.title, description: t.description || "" };
    if (!t.repeat) {
      if (t.dueAt) out.push({ ...base, id: `task:${t.id}:${t.dueAt}`, due: t.dueAt });
      continue;
    }
    const tz = t.tz || "America/Chicago";
    const today = lib.ymdInTz(nowMs, tz);
    for (const d of [lib.addDays(today, -1), today]) {
      if (d < t.date || !lib.occursOn(t.repeat, d)) continue;
      const due = lib.zonedToUtc(d, t.time, tz);
      out.push({ ...base, id: `task:${t.id}:${due}`, due });
    }
  }
  return out;
}

async function sendTelegram(env, r, due, sendAt, late, fetchImpl) {
  // Title, then notes only if there are any: no blank lines or debug info. Timing is still in the /log.
  const notes = (r.description || "").trim();
  const text = `${late ? "[late] " : ""}${r.title}${notes ? "\n" + notes : ""}`;
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: env.TG_CHAT, text }),
    });
    return res.ok ? { ok: true } : { ok: false, error: `${res.status} ${(await res.text()).slice(0, 200)}` };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

const json = (d) => new Response(JSON.stringify(d, null, 2), { headers: { "content-type": "application/json" } });
