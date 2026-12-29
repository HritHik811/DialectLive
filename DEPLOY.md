# Deploying DialectLive for $0/month

A working, HTTPS, WebSocket-capable deployment with no credit card and no
monthly bill. Read [What "free" actually costs you](#what-free-actually-costs-you)
before you commit to it — the limits are real, and one of them (idle spin-down)
is visible to your users.

Everything here was chosen because it survives the awkward shape of this app:
**a single WebSocket held open for minutes at a time**, which is the workload
free tiers are worst at.

---

## The architecture

| Layer | Host | Free allowance | Why this one |
| --- | --- | --- | --- |
| Frontend (`frontend/`) | **Cloudflare Pages** | Unlimited bandwidth and requests; 500 builds/mo | Static SPA with free TLS. Unlimited bandwidth is the point: it keeps Render's *metered* allowance entirely available for audio. |
| Backend (`backend/`) | **Render** free web service | 750 instance-hours/mo per workspace | One of the few free hosts that runs a persistent process and documents WebSocket support with **no maximum connection duration**. |
| Model | **Gemini API** free tier | Live models free of charge within rate limits | `gemini-3.8-live` is listed free-of-charge on Google's pricing page. This is what makes $0 possible at all. |

```
                      ┌─────────────────────────────┐
  Browser ── https ──►│ Cloudflare Pages            │  SPA, unlimited bandwidth
                      │ dialectlive.pages.dev       │
                      └─────────────────────────────┘
       │
       │  wss://  (mic audio up, voice audio down)
       ▼
                      ┌─────────────────────────────┐
                      │ Render free web service     │  FastAPI, 1 uvicorn worker
                      │ dialectlive-api.onrender.com│  GEMINI_API_KEY lives ONLY here
                      └─────────────────────────────┘
       │
       │  Gemini Live API socket (one per active session)
       ▼
                      ┌─────────────────────────────┐
                      │ Google Gemini Live          │
                      └─────────────────────────────┘
```

Two separate origins, so **CORS and the WebSocket `Origin` check both matter**
and both have to be configured. (If you later want one origin and no CORS at
all, see [the always-on alternative](#alternative-always-on-0-on-a-free-vm).)

### Why the key stays server-side

`GEMINI_API_KEY` is set on Render only. It is never a `VITE_*` variable —
Vite inlines every `VITE_*` value into the JavaScript bundle it ships to the
browser, so anything named that way is public by definition. The browser talks
only to your backend; your backend is the only thing that holds the key.

---

## What "free" actually costs you

Be honest with yourself about these before showing the link to anyone.

### Render free web service

- **It sleeps.** Render spins a free web service down after 15 minutes with no
  inbound traffic, and waking it takes about a minute, during which the browser
  sees a Render loading page.
- **An active conversation will not be cut off.** Since February 2026, an
  incoming WebSocket message from an existing connection counts as activity,
  not just HTTP requests. Before that change a service could spin down *while*
  streaming. DialectLive sends a mic chunk roughly ten times a second, so a
  live session keeps itself awake comfortably.
- **A new WebSocket connection also wakes a sleeping service**, so nobody is
  permanently locked out — they just wait.
- **750 instance-hours per workspace per month.** A sleeping service consumes
  none. If you exhaust them, Render suspends *all* your free web services until
  the next month. A 31-day month is 744 hours, so a service kept awake
  round-the-clock sits right on the line — which is why **you should not add an
  uptime pinger**. Fix the cold-start experience instead; this repo already does
  (see below).
- **Outbound bandwidth is metered** against your workspace's included monthly
  allowance. Overage is billed, and with no payment method on file your free
  services are suspended for the rest of the month. Render's free-tier docs
  don't print the number — check **Billing** in the dashboard for yours.
- One instance only, no persistent disk, no shell, and Render may restart a free
  service at any time.

Rough audio budget, so the bandwidth line isn't abstract: output is 24 kHz mono
PCM16, which is 48 KB/s raw and about 64 KB/s once base64-encoded for JSON
transport. A 10-minute session with the AI talking nonstop is therefore ~38 MB
of egress; real conversations are maybe half that, since the model is silent
while the learner speaks. Against a 5 GB allowance that's roughly **130
worst-case sessions a month, several hundred realistic ones**. Fine for a
portfolio demo; not a product.

> You may find blog posts claiming Render's free tier doesn't support
> WebSockets at all. That is wrong — it's usually a competing platform's
> marketing. Render's own WebSocket docs state there's no enforced maximum
> duration, and their changelog entry on free services and WebSocket messages
> only makes sense if free WebSockets work. Verify it yourself in
> [step 6](#step-6--verify-the-deployment); older third-party guides have also
> claimed a 5-minute cap, so a long-session test is worth running once.

### Cloudflare Pages free plan

- Unlimited bandwidth and static requests — no traffic ceiling at any tier.
- 500 builds/month, **1 concurrent build**, 20-minute build timeout.
- 20,000 files per site, 25 MiB per file. (This app ships about five.)

### Gemini API free tier

- Live models are free of charge **within rate limits**.
- Google publishes the *existence* of free-tier RPM/TPM/RPD limits for Live
  models but not the numbers. Check your quota in
  [AI Studio](https://aistudio.google.com/) and expect low concurrency.
- **Do not link a billing account.** A project with no billing stays on the
  free tier; linking one moves it to Tier 1, where usage past the free
  allowance is billable. Not linking is your actual spend guarantee, in the
  same way that not upgrading is the guarantee on Oracle's free tier.
- This is the ceiling you'll hit first, not the hosting. A free Gemini key is
  the reason to care about [access control](#hardening-worth-doing).

---

## Repository layout

The GitHub repo's **root is this folder** (`LiveDialect/`), so it contains
`backend/`, `frontend/`, `deploy/`, `render.yaml` and this file. The sibling
`Doc/` folder (report, diagrams) is deliberately *not* in the repo — nothing in
the deployment reads it, and Render's Blueprint is only ever read from the repo
root.

If you'd rather publish one repo containing both folders, three things change:
`render.yaml` moves up a level and its `rootDir` becomes `LiveDialect/backend`,
and Cloudflare's root directory becomes `LiveDialect/frontend`.

### Before the first commit

`.gitignore` already excludes `.env`, `.venv/`, `__pycache__/`, `node_modules/`
and `dist/`. **`backend/.env` contains a live `GEMINI_API_KEY`** — the
`.env.example` templates are what belong in git. Confirm it before you commit:

```bash
git status --short            # backend/.env must NOT appear
git check-ignore -v backend/.env   # should print the matching .gitignore rule
```

If a key ever does reach a commit, treat it as public and rotate it in AI
Studio — removing the file in a later commit does not remove it from history.

## Before you start

1. The repo pushed to **GitHub** — both hosts deploy from git.
2. A **Gemini API key** from [AI Studio](https://aistudio.google.com/apikey),
   on a project with **no billing account linked**.
3. A **Supabase** project with sign-in set up: section 1 of
   [OPERATIONS.md](./OPERATIONS.md).

**Pick both names now**, because each host's URL is derived from the service
name, and knowing both up front avoids a chicken-and-egg between
`ALLOWED_ORIGINS` and `VITE_WS_URL`:

| Thing | Name you choose | URL you will get |
| --- | --- | --- |
| Render service | `dialectlive-api` | `https://dialectlive-api.onrender.com` |
| Pages project | `dialectlive` | `https://dialectlive.pages.dev` |

Substitute your own names everywhere below.

---

## Step 1 — Backend on Render

Render reads [`render.yaml`](./render.yaml) in the repo root, which already
pins the plan, the start command, the health check and every non-secret
variable.

1. [render.com](https://render.com) → sign up with GitHub.
2. **New → Blueprint** → pick this repo → Apply.
3. Render prompts for the variables marked `sync: false`. Enter:

   | Variable | Value |
   | --- | --- |
   | `GEMINI_API_KEY` | your key from AI Studio |
   | `ALLOWED_ORIGINS` | `https://dialectlive.pages.dev` |
   | `SUPABASE_URL` | `https://YOUR-PROJECT.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | the **publishable** key, never a secret one |
   | `SENTRY_DSN` | optional; leave empty to skip |

4. Wait for the first deploy (~2 minutes), then confirm:

   ```bash
   curl -s https://dialectlive-api.onrender.com/health
   ```

   Expect `{"status":"ok","model":"gemini-3.8-live",...}`.

If you'd rather click through it manually instead of using the blueprint, the
settings are: **Language** Python 3, **Root Directory** `backend`, **Build**
`pip install -r requirements.txt`, **Start**
`uvicorn main:app --host 0.0.0.0 --port $PORT --workers 1 --ws-max-size 65536`, **Health Check
Path** `/health`, **Instance Type** Free.

### The complete backend environment

```ini
# ---- Secret. Render dashboard only, never committed. ----
GEMINI_API_KEY=<your key from AI Studio>

GEMINI_LIVE_MODEL=gemini-3.8-live

# ---- Must match the Pages origin EXACTLY. No trailing slash. ----
ALLOWED_ORIGINS=https://dialectlive.pages.dev
WS_ENFORCE_ORIGIN=true

# ---- Mandatory on Render. See the warning below. ----
CLIENT_IP_HEADER=cf-connecting-ip

# ---- Sign-in. Keep REQUIRE_AUTH on in production. ----
REQUIRE_AUTH=true
SUPABASE_URL=https://YOUR-PROJECT.supabase.co
SUPABASE_PUBLISHABLE_KEY=<publishable key>

# ---- Tuned for a 512 MB / 0.1 CPU free instance ----
MAX_SESSION_SECONDS=600
MAX_SESSIONS_PER_IP=1
MAX_CONCURRENT_SESSIONS=3
SESSION_STARTS_PER_WINDOW=5
RATE_LIMIT_WINDOW_SECONDS=60

LOG_LEVEL=INFO
PYTHON_VERSION=3.12
```

> ### `CLIENT_IP_HEADER=cf-connecting-ip` is not optional here
>
> Render proxies every request, so without this all visitors look like one
> address and `MAX_SESSIONS_PER_IP=1` would cap the entire site at one session.
>
> Do **not** use `TRUST_PROXY_HEADERS` on Render. Render keeps any
> `X-Forwarded-For` value a visitor sends and adds to it, so that header can be
> faked. `cf-connecting-ip` is always overwritten with the real address.

Why the tuned numbers: `MAX_CONCURRENT_SESSIONS=3` because the free instance
has 0.1 CPU and base64-codes ~20 audio chunks a second per session;
`MAX_SESSION_SECONDS=600` to conserve both bandwidth and instance-hours;
`SESSION_STARTS_PER_WINDOW=5` so a reconnect loop can't burn your Gemini quota.
Raise `MAX_SESSIONS_PER_IP` to `2` if you want to allow two tabs.

`--workers 1` is load-bearing, not a default. `rate_limit.py` keeps its
counters in process, so two workers would mean two independent copies of every
limit, and the effective ceiling would silently double.

---

## Step 2 — Frontend on Cloudflare Pages

1. [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages** →
   **Create** → **Pages** → **Connect to Git** → pick this repo.
2. Build settings:

   | Setting | Value |
   | --- | --- |
   | Project name | `dialectlive` (this becomes your URL) |
   | Framework preset | None |
   | Build command | `npm run build` |
   | Build output directory | `dist` |
   | Root directory | `frontend` |

3. **Environment variables → Production.** These are read at *build* time:

   ```ini
   VITE_WS_URL=wss://dialectlive-api.onrender.com/ws/session
   VITE_API_URL=https://dialectlive-api.onrender.com
   NODE_VERSION=22
   VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=your publishable key
   VITE_CONTACT_EMAIL=the address for privacy questions
   ```

4. **Save and Deploy.**

> `VITE_*` values are **baked into the bundle at build time**, not read at
> runtime. Changing one requires a new build — a redeploy of the existing build
> will keep serving the old value. And never put a secret in one: they ship to
> the browser in plain text.

If you set neither `VITE_*` variable, the app falls back to
`http://localhost:8000` and the deployed site will try to reach the visitor's
own machine. The build in step 6 verifies the real URL made it in.

---

## Step 3 — Close the loop

The two origins have to agree, in both directions:

- Render's `ALLOWED_ORIGINS` must be exactly `https://dialectlive.pages.dev` —
  no trailing slash, no `http://`. It gates both CORS on `/api/config` and the
  `Origin` check on the WebSocket upgrade.
- The frontend's `VITE_WS_URL` must be `wss://` (not `ws://`). A secure page
  cannot open an insecure socket; browsers block it outright.

Changed `ALLOWED_ORIGINS`? Render redeploys automatically. Changed a `VITE_*`?
Trigger a fresh Pages **build**.

### If you add a custom domain

Set it up on Pages, then update Render's `ALLOWED_ORIGINS` to the new origin
(or to a comma-separated list while you migrate — the backend accepts several)
and rebuild the frontend with the matching `VITE_*` values.

---

## Step 4 — Verify the deployment

Run these in order. The first request may take ~60 seconds if the backend is
asleep; that is the spin-down, not a failure.

### Backend reachable

```bash
API=https://dialectlive-api.onrender.com

curl -s $API/health
# {"status":"ok","model":"gemini-3.8-live",
#  "input_sample_rate":16000,"output_sample_rate":24000}

curl -s $API/api/config | head -c 300
# languages, dialects, scenarios, proficiencyLevels, customScenario
```

Confirm the model config survived: `"model"` should be your
`GEMINI_LIVE_MODEL`, and the sample rates must read 16000 in / 24000 out.

### CORS is scoped to your frontend, and only your frontend

```bash
# Allowed origin -> header present
curl -sI -H "Origin: https://dialectlive.pages.dev" $API/api/config \
  | grep -i access-control-allow-origin
# access-control-allow-origin: https://dialectlive.pages.dev

# Anything else -> NO header at all
curl -sI -H "Origin: https://evil.example.com" $API/api/config \
  | grep -i access-control-allow-origin
# (no output — correct)
```

### WebSocket handshake and a real session start

```bash
npx -y wscat -c "wss://dialectlive-api.onrender.com/ws/session" \
  -H "Origin: https://dialectlive.pages.dev"

# then paste (within 10 seconds):
{"type":"start","language":"de","dialect":"bavarian","scenario":"street_food","proficiency":"b2"}
# expect: {"type":"error","code":"unauthenticated", ...}
```

Being refused here is the correct result: it proves nobody can use your Gemini
quota without an account. If you get `ready` instead, sign-in is off, so stop
and check `REQUIRE_AUTH`. Test a real session by signing in on the site.

Then confirm the origin check actually rejects:

```bash
npx -y wscat -c "wss://dialectlive-api.onrender.com/ws/session" \
  -H "Origin: https://evil.example.com"
# expect an HTTP 403 before any upgrade
```

**Run one session past 6 minutes.** This is the test that disproves the stale
"free tier drops WebSockets after 5 minutes" claim for your own deployment. If
it does drop, the frontend reconnects automatically with backoff — you'll see it
in the telemetry panel — but the Gemini conversation context restarts, so you'd
want `MAX_SESSION_SECONDS` under the real limit.

### The AudioWorklet loads over HTTPS as a real file

This is the check that catches the failure mode that only appears in production
builds. `vite.config.js` forces the worklet to be emitted as a standalone asset
because `audioWorklet.addModule()` loads its argument as a *module script*, and
`data:` URLs are forbidden for module scripts — so if Vite inlined it (it's
under the 4 kB default threshold), mic capture breaks only after deploy.

```bash
SITE=https://dialectlive.pages.dev

# 1. Find the entry bundle, then the worklet URL inside it.
ENTRY=$(curl -s $SITE/ | grep -o '/assets/index-[^"]*\.js' | head -1)
WORKLET=$(curl -s $SITE$ENTRY | grep -o '/assets/pcm-recorder-worklet-[^"]*\.js' | head -1)
echo "entry=$ENTRY worklet=$WORKLET"

# 2. It must be a real, separately fetchable file.
curl -sI $SITE$WORKLET | head -3
# HTTP/2 200 ... content-type: text/javascript

# 3. And it must NOT have been inlined.
curl -s $SITE$ENTRY | grep -c 'data:text/javascript'
# 0   <- anything else means the inlining guard is gone

# 4. The production endpoints really are baked in.
curl -s $SITE$ENTRY | grep -o 'wss://[^"]*' | head -1
# wss://dialectlive-api.onrender.com/ws/session
curl -s $SITE$ENTRY | grep -c 'localhost:8000'
# 0   <- anything else means a VITE_* variable was missing at build time
```

### In the browser

1. Open `https://dialectlive.pages.dev` — must be **https**, or
   `getUserMedia` and `AudioWorklet` are unavailable and the app will tell you
   it needs a secure context.
2. DevTools → **Console** must be clean. Specifically *not*:
   - `Failed to load module script` / `DOMException` from `addModule` →
     the worklet got inlined or 404'd (checks above).
   - `has been blocked by CORS policy` → `ALLOWED_ORIGINS` mismatch.
   - `Mixed Content: ... insecure WebSocket` → `VITE_WS_URL` still `ws://`.
3. DevTools → **Network** → filter `worklet` → one request, status 200.
4. Pick a language and scenario, allow the mic, and speak. You should hear a
   reply within a second or two.
5. Expand **Telemetry** at the bottom of the session screen: WebSocket `open`,
   a non-zero reply latency, and mic chunks counting up at 16 kHz. Interrupt
   the AI mid-sentence and watch the barge-in counter increment.

---

## How the app already handles free-tier behaviour

Two things in this repo exist specifically because of the deployment above:

**Cold-start tolerance.** `useAppConfig` retries `GET /api/config` up to five
times with a 12-second per-attempt timeout, giving a sleeping backend about 70
seconds to wake. After the first miss the UI switches to "Waking the server —
free hosting sleeps when idle…" instead of silently spinning or dropping
straight to the offline fallback banner. Because the config fetch starts the
moment the page loads, the wake overlaps with the user reading the landing page
and picking a language — so by the time they start talking, the backend is
usually warm. A successful config fetch also *proves* the backend is awake,
which is what makes it safe for the session screen to open a socket right after.

**Reconnection.** Render may restart a free service at any time, and a deploy
replaces the instance, which closes open sockets. `useLiveSession` reconnects
with exponential backoff (0.8s → 6.4s, four attempts) and keeps the transcript
across the gap, so a restart costs the Gemini conversation context but not the
user's session history or their end-of-session recap. It deliberately does *not*
retry on close codes `1008` (origin rejected) or `1013` (rate limited), where
retrying would be pointless or rude.

---

## Hardening worth doing

In rough order of how likely you are to need it.

1. **Sign-in is built in.** Keep `REQUIRE_AUTH=true`, and see
   [OPERATIONS.md](./OPERATIONS.md) for accounts, limits, backups and recovery.
2. **Watch the first week's usage.** Render's **Billing** page shows instance
   hours and bandwidth. If hours drain faster than expected, the health check
   is the first thing to remove from `render.yaml`.
3. **Redis-backed rate limiting** — only if you ever run more than one
   instance. `rate_limit.py` is deliberately a small `acquire`/`release`
   surface so it can be swapped. On a single free instance the in-process
   version is exact and Redis would be strictly worse.
4. **Pin your dependencies.** `requirements.txt` uses `>=`, so a rebuild months
   from now may pull a different `google-genai` and behave differently. Freeze
   them once you have a deployment you trust.
5. **A custom domain** on Pages (free, and Pages allows 100 per project), which
   also means your URL survives moving the backend elsewhere.

---

## Alternative: always-on $0 on a free VM

If the spin-down is unacceptable and you'll trade setup effort for it, an
**Oracle Cloud Always Free** VM runs this permanently with no sleep, no
instance-hour budget, and everything on one origin.

`deploy/docker-compose.yml` and `deploy/Caddyfile` in this repo are that
deployment. Caddy obtains and renews TLS itself, serves the built SPA, and
proxies `/api/*` and `/ws/*` to the backend — **same origin, so CORS stops
existing** and `VITE_WS_URL` isn't even needed (it defaults to the page's own
origin).

```bash
# On the VM, with a domain's A record pointed at it:
cd frontend && npm ci && npm run build && cd ..
cp backend/.env.example backend/.env   # add your GEMINI_API_KEY
export SITE_DOMAIN=dialectlive.example.com
docker compose -f deploy/docker-compose.yml up -d --build
```

Know what you're signing up for:

- The Always Free ARM allowance was **halved in June 2026**, from 4 OCPU/24 GB
  to **2 OCPU/12 GB**, with no announcement. Provision to the current numbers;
  building to the old ones gets instances disabled.
- It's **arm64**. Both images used here are multi-arch, so this works unchanged.
- A card is required for identity verification, the instance must be created in
  your home region, and **capacity for free ARM instances is often unavailable**
  — expect to retry.
- Oracle can **reclaim an instance left idle for 7 days**.
- **Stay on the Always Free account type.** Not upgrading to Pay As You Go is
  what makes a bill impossible rather than merely unlikely — the same logic as
  not linking billing to your Gemini project.

### Hosts that look like options but aren't

- **Fly.io** — no free tier since 2024; new accounts get a ~2 VM-hour trial,
  and there is no default spending cap.
- **Hugging Face Spaces** — Docker Spaces now require a paid PRO plan. Only
  static Spaces are free, which can't run FastAPI.
- **Vercel / Netlify functions** — serverless; they cannot hold a WebSocket
  open for a conversation. Fine for the frontend, impossible for this backend.
- **Google Cloud Run** — technically works, but bills for the entire socket
  duration, and autoscaling gives each instance its own copy of the in-process
  rate limiter.

---

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| First visit shows "Waking the server…" for ~a minute | Free-tier spin-down after 15 min idle | Expected. Don't add an uptime pinger — 744 h/month against a 750 h allowance leaves no margin. |
| Amber "couldn't load the language list" banner | All five config attempts failed | Backend is down, not asleep. Check Render logs. |
| Console: `blocked by CORS policy` | `ALLOWED_ORIGINS` ≠ the Pages origin | Match it exactly, no trailing slash. |
| WS closes immediately, HTTP 403 | `Origin` not in `ALLOWED_ORIGINS` | Same fix. Verify with the `wscat` check above. |
| `Mixed Content: insecure WebSocket` | `VITE_WS_URL` is `ws://` | Use `wss://`, then **rebuild** (not redeploy). |
| Second visitor: "You already have 1 practice session(s) open" | `CLIENT_IP_HEADER` is missing, so everyone shares the proxy IP | Set it to `cf-connecting-ip` and redeploy. |
| `{"code":"server_misconfigured"}` on connect | `GEMINI_API_KEY` unset on Render | Set it in the dashboard; it is never in git. |
| `{"code":"upstream_error"}` after `ready` | Gemini rejected the session | Usually free-tier rate limits or a retired model name. Check Render logs for `event=session_error` and your AI Studio quota. |
| Site loads but requests go to `localhost:8000` | `VITE_*` missing at build time | Set them in Pages → Production, then rebuild. |
| `Failed to load module script` from `addModule` | Worklet inlined as a `data:` URL | The `assetsInlineLimit` guard in `vite.config.js` was removed. Restore it. |
| All free services suspended mid-month | 750 instance-hours or bandwidth exhausted | Check Render Billing. Lower `MAX_SESSION_SECONDS`, remove any pinger. |

---

## Reference

- Render free tier: <https://render.com/docs/free>
- Render WebSockets: <https://render.com/docs/websocket>
- Render changelog, free services + WebSocket activity:
  <https://render.com/changelog/free-web-services-now-remain-active-while-receiving-websocket-messages>
- Cloudflare Pages limits: <https://developers.cloudflare.com/pages/platform/limits>
- Gemini API pricing: <https://ai.google.dev/gemini-api/docs/pricing>
- Gemini API rate limits: <https://ai.google.dev/gemini-api/docs/rate-limits>
- Gemini Live API: <https://ai.google.dev/gemini-api/docs/live>

Free tiers change often, and two of the hosts originally considered for this
guide changed terms during 2026. Re-check the limits above before relying on
them.
