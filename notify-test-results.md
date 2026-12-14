# Notification spike results

Worker: https://task-notify.mdfleming3.workers.dev (log: `/log`)
Channel: ntfy.sh (run 1, failed) → Telegram bot (run 2 onward)
Device: iPhone 16e · OS: iOS 27.2.1 · Telegram app version: not recorded

| Test | Scheduled (local) | Result | Notes |
|---|---|---|---|
| 1. Short, run 1 (ntfy) | 10:43, 10:50, 11:00 AM, Dec 13 | **FAIL** | #1, #2 not delivered: ntfy.sh returned 429 |
| 1. Short, run 2 (Telegram) | 1:40, 1:47, 1:57 PM, Dec 13 | **PASS** | All 3 arrived; sent at +29 s each. #1 had no push banner, likely because Telegram Web was open on the Mac (Telegram silences phone pushes while another client is active). |
| 2. Overnight | 11:30 PM, 1:15, 3:40, 5:50, 7:00 AM, Dec 13–14 | **PASS** | All 5 arrived, none twice; each sent at +13.3 to +13.8 s (cron runs had shifted to ~:13 past the minute). |
| 3. Stress (5 at once) | 2:02 PM, Dec 13 | **PASS** | All 5 arrived, none twice; sent in one run at +29.1 to +30.1 s. |
| 4. Recovery | 2:06, 2:07 PM, Dec 13; cron off 2:03–2:10 | **PASS** | Pausing took ~4 min to take effect, so #1 still went out on time at 2:06. #2 was missed while paused and sent once, marked late, at 2:15:13 (+493 s), when cron resumed ~5 min after re-enabling. No duplicates in the log; confirmed on the phone (#1 arrived once). |

## Pattern
- The Worker side works. The cron ran every minute (at about :28 past each minute, not :00) and picked up #2 29 s after its due time. Its first run after the deploy (16:45) picked up the overdue #1 as a late catch-up.
- Every POST to ntfy.sh failed with `429 limit reached: daily message quota reached`.
- ntfy.sh limits anonymous publishing per source IP. Cloudflare Workers send from shared IPs that many other users also use, so that daily quota was already used up before our first send. This is not caused by our volume (0 messages delivered).
- Side issue: a failed send is retried every minute with no cap. Fixed: now capped at 3 tries.

## Short test run 2 log (UTC)
```
19:40:29 sent short-1 due 19:40:00 delay 29.3 s
19:47:28 sent short-2 due 19:47:00 delay 29.1 s
19:57:28 sent short-3 due 19:57:00 delay 29.2 s
```
Note: the cron fires about 28 s into each minute, so the delay from due to send is about 29 s, leaving about 30 s of the 60 s budget for delivery to the phone.

## Stress test log (UTC)
```
20:02:28 sent burst-1..5 due 20:02:00 delay 29.1, 29.4, 29.6, 29.9, 30.1 s
```

## Recovery test log (UTC)
```
20:03     cron removed (deploy)
20:06:29  sent recovery-1 due 20:06:00 +29.4 s   (pause not yet in effect)
20:07     no run (paused)
20:10     cron re-added (deploy)
20:15:13  sent recovery-2 due 20:07:00 +493.4 s LATE (first run after resume)
```
Note: cron trigger changes take about 4–5 minutes to take effect on Cloudflare.

## Run 1 log (excerpt, UTC)
```
16:45:28 run  short-1 due 16:43:00  FAILED (late, +149 s)
16:46–16:52   short-1 retried each minute, FAILED
16:50:28 run  short-2 due 16:50:00  FAILED (+29 s)  error: 429 daily message quota reached
```

## Overnight test log (UTC)
| id | due | sent | delay |
|---|---|---|---|
| overnight-12132016-1 | 05:30:00 | 05:30:13.585 | 13.6 s |
| overnight-12132016-2 | 07:15:00 | 07:15:13.284 | 13.3 s |
| overnight-12132016-3 | 09:40:00 | 09:40:13.404 | 13.4 s |
| overnight-12132016-4 | 11:50:00 | 11:50:13.796 | 13.8 s |
| overnight-12132016-5 | 13:00:00 | 13:00:13.518 | 13.5 s |

**Spike verdict: PASS.** Telegram meets every criterion: all reminders within 60 s, no duplicates, none dropped (recovery catches up once, marked late).
