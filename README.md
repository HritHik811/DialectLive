# DialectLive

Practise speaking a language out loud with an AI that plays a local, then see
your mistakes marked. It covers English, German, Spanish and French in ten
regional varieties, from Bavarian to Québécois.

**Try it: [dialectlive.pages.dev](https://dialectlive.pages.dev)** (needs a
microphone and a free account)

![Home page](docs/home.png)

## What it does

- **Live voice conversation.** Speak naturally and interrupt the AI
  mid-sentence. It uses Gemini's native audio-to-audio Live API, with no
  separate speech-to-text and text-to-speech steps.
- **Corrections as you talk.** Each mistake shows what you said, the natural
  version, a short reason and a category. Regional slang is explained too.
- **Real situations.** Order street food, ask for directions, chat with a taxi
  driver, haggle at a market, or describe your own. Pick a level (A2/B1, B2 or
  C1/Native), then change it, slow the AI down or ask it to explain at any time.
- **A review after every session**, with your recurring mistakes and the slang
  you heard, exportable as Markdown or JSON.
- **Accounts and history.** Sign in with Google or email. You can delete one
  conversation or your whole account. Voice recordings are never stored.

![A conversation with a correction and slang explained](docs/conversation.png)

*Screenshot uses sample data.*

## How it works

```mermaid
flowchart LR
  B["Browser<br/>React + AudioWorklet"] <-->|"WebSocket: audio, transcripts, corrections"| A["Backend<br/>FastAPI on Render"]
  A <-->|"Live API"| G["Gemini Live"]
  B <-->|"sign-in, own history"| S["Supabase<br/>Auth + Postgres"]
  A -->|"daily limit"| S
```

| Part | Built with |
| --- | --- |
| Frontend | React 18, Vite, Web Audio, on Cloudflare Pages |
| Backend | Python, FastAPI, WebSockets, on Render |
| AI | Gemini Live, with tool calls for structured corrections |
| Accounts and data | Supabase Auth and Postgres with Row Level Security |
| Automation | GitHub Actions for tests, dependency checks and encrypted weekly backups |

## Engineering highlights

- **Keeping replies quick.** Mic audio goes out in 40 ms chunks, the AI starts
  replying after 500 ms of silence (700 ms at the lowest level), and it speaks before
  it reports corrections, so feedback never holds up the reply.
- **Security in layers.** The Gemini key never reaches the browser. The backend
  verifies every sign-in token, checks the request's origin, and limits sessions
  per user, per address and per day. The database lets users reach only their
  own rows, and tests check that against real Postgres.
- **Tested without the network.** The backend suite replaces Gemini with a stub,
  and a load test runs against a fake Gemini, so neither costs anything.
- **Runs on free plans.** See [DEPLOY.md](./DEPLOY.md) for the setup and its limits.

## Quick start

You need Python 3.10+, Node.js 20.19+ or 22.12+, and a
[Gemini API key](https://aistudio.google.com/apikey) with Live API access.

**1. Backend**

```bash
cd backend
python -m venv .venv
source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env           # Windows: copy .env.example .env
# edit .env and set GEMINI_API_KEY
uvicorn main:app --reload --port 8000
```

**2. Frontend**, in a second terminal

```bash
cd frontend
npm install
cp .env.example .env           # the defaults already point at localhost:8000
npm run dev
```

Open `http://localhost:5173`, allow the microphone and start talking. Accounts
are off until you add Supabase settings, so you don't need them to try it.

If something is wrong, `http://localhost:8000/health` should answer
`{"status":"ok", ...}`. Browsers block the microphone except on `https://` and
`localhost`.

## More documentation

- [DEPLOY.md](./DEPLOY.md): putting it online for free, and checking it works
- [OPERATIONS.md](./OPERATIONS.md): accounts, limits, stress test, monitoring,
  backups, and what to do when something goes wrong

Released under the [MIT License](./LICENSE). The rest of this page is the
technical reference.

## Design decisions

**One source of truth.** Every language, dialect and scenario is defined once,
in `backend/personas.py`. The frontend fetches them at load time from
`GET /api/config` rather than keeping its own list — those `id` values are sent
verbatim in the WebSocket `start` message, and two hand-maintained lists is how
they drift apart. `frontend/src/config/languages.js` retains only a deliberately
minimal offline stub, shown behind a visible banner when the config fetch fails.

Adding a language is therefore a **backend-only** change: one entry in
`LANGUAGES`, no component or route code touched.

**Barge-in is native.** The Gemini Live API's own voice-activity detection
decides when the user has started talking over the model; the backend just
forwards the `interrupted` signal, and the frontend immediately stops every
audio buffer it has queued for playback.

**Sample rates are fixed by the API.** Mic input must be 16 kHz mono PCM16,
output arrives as 24 kHz mono PCM16. Both are handled already
(`pcm-recorder-worklet.js` downsamples input; `useLiveSession.js` schedules
output) — don't change these unless Google's API changes them.

## Accounts and saved history

Optional for local work, required in production. Sign-in (Google, or email and
password) and storage use Supabase. The browser reads and writes its own history
directly, and Row Level Security in [`supabase/schema.sql`](./supabase/schema.sql)
keeps users apart; `supabase/tests` proves it against a real Postgres. Voice
recordings are never stored. Setup steps are in [OPERATIONS.md](./OPERATIONS.md).

## HTTP & WebSocket API

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Liveness probe. Reports the model in use and the fixed input/output sample rates. |
| `GET /api/config` | Languages, dialects, scenarios, proficiency levels and the custom-scenario character cap, served from `personas.py`. Presentation fields only — roleplay prompts, voice names and pacing guidance stay server-side. |
| `WS /ws/session` | One live conversation. |

### WebSocket protocol

Client → server:

| Message | Meaning |
| --- | --- |
| `{"type":"start","language":…,"dialect":…,"scenario":…,"proficiency":…,"custom_scenario":…,"access_token":…}` | Required first frame, within 10 seconds. `access_token` is the Supabase token when sign-in is on. `custom_scenario` is required when `scenario` is `"custom"`; an unknown `proficiency` falls back to the default rather than refusing the session. |
| `{"type":"audio","data":"<base64 PCM16 16kHz>"}` | One 40 ms mic chunk. The server accepts at most 60 messages a second, with short bursts allowed. |
| `{"type":"text","text":"…"}` | Optional typed turn. |
| `{"type":"control","action":"slow_down"\|"explain"\|"set_proficiency","value":…}` | Mid-session pacing change. |
| `{"type":"stop"}` | Clean shutdown. |

Server → client:

| Message | Meaning |
| --- | --- |
| `{"type":"ready","session_id":…,"max_session_seconds":…}` | Gemini session is live. |
| `{"type":"audio","data":"<base64 PCM16 24kHz>"}` | Audio to play. |
| `{"type":"input_transcript","text":…}` | Incremental transcript of the user. |
| `{"type":"output_transcript","text":…}` | Incremental transcript of the AI. |
| `{"type":"interrupted"}` | Barge-in — clear the playback queue now. |
| `{"type":"turn_complete"}` | Flush the buffered turn into the transcript. |
| `{"type":"feedback","corrected_text":…,"had_errors":…,"error_notes":…,"corrections":[…],"slang_used":[…]}` | Grammar + slang feedback for the turn (see below). |
| `{"type":"control_applied","action":…,"value":…}` | A control was accepted; the UI uses it to confirm the action. |
| `{"type":"session_limit","message":…}` | `MAX_SESSION_SECONDS` reached; the socket closes next. |
| `{"type":"closing","code":…,"reason":…}` | The server is ending the session; the browser should close the socket. Hosting proxies can delay a close that the server starts. |
| `{"type":"error","code":…,"message":…,"retry_after_s":…}` | Something went wrong; `code` tells the client whether retrying helps. |

Close codes: `1008` policy (origin not allowed, invalid `start`, not signed in, daily limit), `1011`
server misconfigured, `1013` rate limited. The frontend auto-reconnects with
exponential backoff on abnormal closes, but never on `1008`/`1013`.

### Feedback payload

```jsonc
{
  "corrected_text": "ich möchte ein Bier",   // whole utterance, rewritten
  "had_errors": true,
  "error_notes": "Too blunt for a shop.",
  "corrections": [{
    "original": "ich will",        // quoted verbatim, so the UI can highlight it
    "correction": "ich möchte",
    "explanation": "More polite when ordering.",
    "category": "politeness"       // closed enum — see CORRECTION_CATEGORIES
  }],
  "slang_used": [{
    "term": "passt scho",
    "meaning": "that's fine",
    "literal": "it fits already",  // "" when the term isn't idiomatic
    "usage_note": "Very Bavarian; casual only."
  }]
}
```

`category` is a closed enum rather than free text because that's what lets the
end-of-session recap group recurring mistakes — free-text explanations don't
cluster. Two robustness notes: the backend drops correction entries missing
`original` or `correction` (the UI can't render them), and treats a non-empty
`corrections` list as authoritative when the model reports `had_errors: false`,
which it occasionally does. If `corrections` is absent entirely, the frontend
falls back to a word diff against `corrected_text`.

### Mid-session controls

`system_instruction` is fixed for the life of a Live API session, so "slow
down" can't rebuild the prompt. Instead the system prompt declares a
`DIRECTOR NOTES` contract: any message prefixed `[DIRECTOR]` is an
out-of-character instruction to obey silently and never read aloud. Controls
arrive as a realtime text turn with that prefix (`personas.build_director_note`).
A level change also updates the stored start parameters, so a reconnect
rebuilds the session at the level the learner last chose.

## Configuration

All backend settings are environment variables, parsed in one place
(`backend/settings.py`) and documented in `backend/.env.example`. **Any numeric
limit set to `0` means unlimited.**

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | — | Required. Server-side only; never shipped to the browser. |
| `GEMINI_LIVE_MODEL` | `gemini-3.8-live` | Google rotates Live model names; see https://ai.google.dev/gemini-api/docs/live |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated. Used for both CORS and the WebSocket `Origin` check. |
| `FRONTEND_ORIGIN` | — | Legacy single-origin alias, used only if `ALLOWED_ORIGINS` is unset. |
| `WS_ENFORCE_ORIGIN` | `true` | Reject WebSocket upgrades from unlisted origins. Requests with no `Origin` (curl, tests, probes) are still allowed. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | — | Turn on sign-in and the daily limit. Never use a secret key here. |
| `REQUIRE_AUTH` | on if `SUPABASE_URL` is set | Set to `true` in production, so missing settings refuse sessions instead of opening the app. |
| `CLIENT_IP_HEADER` | — | Header the host always overwrites with the visitor's address. `cf-connecting-ip` on Render. |
| `TRUST_PROXY_HEADERS` | `false` | Use the **last** `X-Forwarded-For` entry. Only behind a proxy you run yourself. |
| `MAX_SESSION_SECONDS` | `900` | Hard cap on one conversation. |
| `MAX_SESSIONS_PER_IP` | `2` | Concurrent sessions per client IP. |
| `MAX_SESSIONS_PER_USER` | `2` | Concurrent sessions per signed-in user. At the limit, a new one replaces the oldest. |
| `START_TIMEOUT_SECONDS` | `10` | Drops connections that open and stay silent. |
| `IDLE_TIMEOUT_SECONDS` | `20` | Ends a conversation whose microphone data stops arriving. |
| `SENTRY_DSN`, `APP_ENV` | — | Optional error reports, without conversations or user details. |
| `ENABLE_DOCS` | `false` | Serve the API explorer at `/docs`. |
| `MAX_CONCURRENT_SESSIONS` | `50` | Concurrent sessions per process. |
| `SESSION_STARTS_PER_WINDOW` | `10` | New sessions per IP per window — stops a reconnect loop burning quota. |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | Window for the above. |
| `LOG_LEVEL` | `INFO` | `DEBUG` adds per-message detail. |

Frontend (`frontend/.env`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_WS_URL` | `ws://localhost:8000/ws/session` | Live session endpoint. |
| `VITE_API_URL` | derived from `VITE_WS_URL` | Backend origin for `GET /api/config`. Usually leave unset. |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | — | Sign-in and saved history. Public values; never use a secret key here. |
| `VITE_SENTRY_DSN` | — | Optional error reports. |
| `VITE_CONTACT_EMAIL` | the app's address | Contact shown on the privacy page. |

## Observability

Sessions log as single-line `key=value` records, which grep cleanly and parse
in log aggregators without a JSON formatter:

```
event=session_start session=1f3a9c20 ip=127.0.0.1 lang=de dialect=bavarian scenario=street_food active_total=1
event=tool_call session=1f3a9c20 name=provide_feedback latency_ms=41.2 had_errors=true
event=barge_in session=1f3a9c20 count=3
event=session_end session=1f3a9c20 reason=client_stop duration_s=86.4 turns=12 tool_calls=12 tool_latency_p50_ms=38.9 interruptions=3
```

`reason` on `session_end` is one of `client_stop`, `client_disconnect`,
`duration_cap`, `upstream_closed`, `server_error`, `idle`, `replaced`.

The custom-scenario description is logged as a character count only — it's the
learner's own words, not telemetry.

In the browser, the collapsible **Connection details** panel at the bottom of a session
shows the same picture from the other side: socket state and close code,
session id, turn and barge-in counts, reply latency (measured from the last
moment the mic heard you to the first audio chunk of the reply), and
audio chunk counts in both directions.

## Tests

Backend: see below. Database rules: `cd supabase/tests && npm install && npm test`.
Stress test with a fake Gemini: see [OPERATIONS.md](./OPERATIONS.md).

```bash
cd backend
pip install -r requirements-dev.txt
pytest
```

The backend suite needs no network and no API key: the Gemini session is replaced by
a stub (`tests/conftest.py`) that records what the app sent upstream and
replays scripted events downstream, so the whole WebSocket bridge is covered —
handshake validation, audio decoding, the feedback tool round trip, controls,
rate limits, the duration cap, and upstream failures. `parse_live_message` is
deliberately split out of `LiveSession.receive()` so malformed model output can
be tested without a socket.

## Notes / things to adjust for production

- **Rate limiting is in-process.** With N uvicorn workers the effective
  ceiling is `N × MAX_CONCURRENT_SESSIONS`. For a hard global cap, back
  `rate_limit.py` with Redis — its `acquire`/`release` surface is deliberately
  small enough to swap.
- **Auth.** The shared `GEMINI_API_KEY` stays server-side. Users sign in with
  Supabase; the backend verifies each token against Supabase's public keys and
  counts the session against a daily limit held in the database.
- **Voices.** Each dialect maps to a Gemini prebuilt voice in `personas.py`.
  Gemini doesn't offer true per-dialect accents in the voice itself — the
  accent and slang come from the system prompt, which the Live API's native
  audio generation follows closely, but voice *timbre* is the fixed prebuilt set.
- **Scaling.** Each open WebSocket holds one Gemini socket open for the whole
  conversation. Run behind a process manager and a load balancer with sticky
  WebSocket connections.
- **Origin checks are not auth.** `WS_ENFORCE_ORIGIN` stops a stray browser
  page from opening sessions; it does nothing against a non-browser client,
  which simply omits the header.
- **Don't let the AudioWorklet get inlined.** `vite.config.js` forces
  `pcm-recorder-worklet.js` to be emitted as a real asset. It's under Vite's
  4 kB inline threshold, and `audioWorklet.addModule()` loads its argument as a
  module script — for which `data:` URLs are not allowed. Inlined, mic capture
  fails in production builds only. Keep that config entry if you move the file.
- **Custom scenarios go into the prompt**, so the backend collapses whitespace,
  strips non-printables and caps the length before use, and the scenario prompt
  tells the model to treat the description as a stage direction and ignore
  anything in it that reads like an instruction. If you raise
  `MAX_CUSTOM_SCENARIO_CHARS`, keep that sanitisation.

## Project layout

```
backend/
  main.py                 FastAPI app, WebSocket bridge, guardrails
  gemini_live_client.py   Gemini Live session wrapper, message normalisation,
                          director notes
  personas.py             Languages, dialects, scenarios, proficiency levels,
                          prompt building, and the /api/config payload
  settings.py             All environment configuration, in one place
  auth.py                 Verifies Supabase sign-in tokens, claims daily sessions
  monitoring.py           Optional Sentry error reports
  rate_limit.py           Per-IP, per-user and global session limits
  logging_utils.py        Structured key=value events + per-session metrics
  tests/
    conftest.py           Env setup + the Gemini stub
    test_personas.py      Prompt generation, sanitisation, config payload
    test_tool_parsing.py  Live API message normalisation
    test_rate_limit.py    Concurrency and start-rate limits
    test_config_endpoint.py  /health, /api/config, CORS
    test_ws_session.py    Handshake, pumps, controls, guardrails
    test_security.py      Sign-in, origins and abuse limits
  pytest.ini
  requirements.txt
  requirements-dev.txt
  .env.example

frontend/
  src/
    App.jsx                    Navigation between pages, and the sign-in gate
    components/
      LandingPage.jsx
      AuthScreen.jsx           Sign in, sign up, password reset
      Brand.jsx                Logo
      Correction.jsx           A phrase with its correction marked
      History.jsx              Saved sessions, common mistakes, account deletion
      Privacy.jsx              Privacy page, at /privacy
      PersonaSelector.jsx      Renders the fetched language list
      ScenarioSelector.jsx     Scenarios, level picker, custom scenario form
      LiveSession.jsx          Session states, mic meter, pacing controls
      TranscriptFeed.jsx       Expandable corrections, interactive slang chips
      SessionRecap.jsx         End and review summary + Markdown/JSON export
      TelemetryPanel.jsx       Collapsible socket/latency diagnostics
    hooks/
      useAppConfig.js          Fetches /api/config, loading/fallback states
      useLiveSession.js        WebSocket + mic capture + playback + telemetry
      useAuth.js               Supabase sign-in state
      useSessionSaver.js       Saves finished conversations
    lib/
      supabase.js              Supabase client
      history.js               Reads and writes saved sessions
      monitoring.js            Optional Sentry error reports
      recap.js                 Recap aggregation and export (no DOM deps)
    audio/
      pcm-recorder-worklet.js  Mic → 16kHz PCM16 downsampler
    config/
      languages.js             Config fetch, normalisation, offline fallback
    styles.css
  public/_headers              Security headers for Cloudflare Pages
  index.html
  package.json
  vite.config.js               Keeps the worklet from being inlined
  .env.example

supabase/                      Tables, access rules, and their tests
loadtest/                      Stress test with a fake Gemini
deploy/                        Docker and Caddy setup for your own server
docs/                          Screenshots
.github/workflows/             Tests on every change, weekly encrypted backup
render.yaml                    Backend hosting settings
```
