# task-app

## Phase 1: notification spike (worker/)
1. `cd worker && npm install && npx wrangler login`
2. `npx wrangler kv namespace create KV`, then put the id in `wrangler.toml`
3. `npx wrangler secret put NTFY_TOPIC` (subscribe to the same topic in the ntfy app)
4. `npx wrangler deploy`
5. Schedule a test: `node scripts/schedule.mjs short` (also `burst`, `recovery`, `overnight 23:30,02:10,07:00`)
6. Read results: `https://task-notify.<subdomain>.workers.dev/log`
7. Recovery test: remove the cron in the dashboard (Triggers), let 2 reminders come due, add it back.

Unit test: `npm test`

## Phase 2: app (GitHub Pages)
1. Push this repo to GitHub (public). Settings → Pages → Deploy from branch `main`, folder `/`.
2. Create a fine-grained token: this repo only, Contents read and write. On the phone, open the Pages URL, tap ⚙︎, enter `owner/repo`, the branch and the token. It is stored only in that browser.
3. Safari → Share → Add to Home Screen.
4. Worker: in `wrangler.toml` add `[vars] GH_REPO = "owner/repo"`, then `npx wrangler secret put GH_TOKEN` (a read-only Contents token) and `npx wrangler deploy`.

Tests: `node tests/lib.test.mjs` (app), `cd worker && npm test` (Worker).
