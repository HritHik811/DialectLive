# Running DialectLive safely

Accounts, limits, monitoring, backups and what to do when something goes wrong.
Deployment itself is in [DEPLOY.md](./DEPLOY.md). Do section 1 first.

## 1. Set up sign-in (about 20 minutes)

1. Create a project at [supabase.com](https://supabase.com) in the region
   closest to your backend. Keep the database password in a password manager.
2. **SQL Editor → New query**: paste all of `supabase/schema.sql` and press Run.
3. **Authentication → URL Configuration**: set the Site URL to
   `http://localhost:5173` for now, and add it under Redirect URLs. When you
   deploy, change the Site URL to your real address and add that too. Only list
   exact addresses you own; no wildcards.
4. **Authentication → Sign In / Providers → Email**: keep **Confirm email** on,
   set the minimum password length to 10, and keep anonymous sign-ins off.
5. **Google sign-in**:
   - In [Google Cloud Console](https://console.cloud.google.com) create a
     project, set up the OAuth consent screen (External), then create an
     **OAuth client ID** of type *Web application*.
   - Under *Authorised redirect URIs* paste the callback address that Supabase
     shows on its Google provider page.
   - Put the client ID and secret into that Supabase page and switch it on. The
     secret belongs only there, never in this repository.
6. **Project Settings → API Keys**: copy the project URL and the *publishable*
   key into both files, then restart both servers:

   ```ini
   # backend/.env
   SUPABASE_URL=https://YOUR-PROJECT.supabase.co
   SUPABASE_PUBLISHABLE_KEY=sb_publishable_...

   # frontend/.env
   VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```

7. **Project Settings → JWT Keys**: the current key must be asymmetric (ECC or
   RSA). If it says "Legacy", migrate it there. This app refuses the old type.

Supabase's built-in email sender allows only a few emails an hour. Before real
users arrive, connect your own SMTP provider under Authentication → Emails.

**Check it:** make two accounts, practise with one, and confirm the other one's
History is empty.

## 2. Limits

| Limit | Where | Default |
| --- | --- | --- |
| Sessions per user in 24 hours | `daily_limit` in `supabase/schema.sql` | 20 |
| Conversations at once, whole site | `MAX_CONCURRENT_SESSIONS` | 3 on Render's free plan |
| Length of one conversation | `MAX_SESSION_SECONDS` | 10 minutes on Render |

Automatic reconnects count as sessions too. Gemini's own limits and cost are
reached long before the server's, so raise these numbers slowly.

To grow past one server: move `rate_limit.py` to Redis first (its counters live
in one process), then add instances, and ask Google for a higher Gemini quota.

## 3. Stress test

Uses a fake Gemini, so it costs nothing. In the `loadtest` folder, with the
backend's virtual environment active:

```bash
uvicorn fake_server:app --port 8123 --log-level error   # terminal 1
python stress.py --users 50                             # terminal 2
```

Repeat with 100, 200 and 400 users. Stop when anything fails or p99 climbs well
above 100 ms: that is this machine's limit. Then run
`python stress.py --users 10 --seconds 3600` and watch the server's memory, which
should stay flat. A hosted free server is far slower than a laptop. Never aim
this at a site you don't own, and check your host's rules before testing it.

## 4. Error monitoring

1. Create a free [Sentry](https://sentry.io) account with two projects: one
   Python (FastAPI) and one React.
2. Put their DSNs in `SENTRY_DSN` (backend) and `VITE_SENTRY_DSN` (frontend).
3. For "is it up?" alerts, use an uptime monitor on `/health`. On Render's free
   plan each check wakes the server and uses free hours, so check rarely.

Reports leave out conversations, tokens, addresses and user details on purpose.

## 5. Backups

Supabase's free plan has no backups. `.github/workflows/backup.yml` makes a
weekly encrypted copy once you add two secrets under **GitHub → Settings →
Secrets and variables → Actions**:

- `SUPABASE_DB_URL`: Supabase → Connect → **Session pooler** connection string,
  with your database password in it.
- `BACKUP_PASSPHRASE`: a long random passphrase. Also keep it in your password
  manager, because without it the backups can't be opened.

Run it once by hand (Actions → Database backup → Run workflow) and check that it
is green. Copies are kept for 60 days. Keep the repository **private** if you use
this: the copies are encrypted, but they still hold people's data. GitHub pauses
schedules in repositories with no activity for 60 days, so look in now and then.

**Restore**, into a NEW Supabase project so nothing good gets overwritten:

```bash
gpg --decrypt backup.sql.gz.gpg | gunzip > restore.sql
# First run supabase/schema.sql in the new project, then:
psql "NEW-PROJECT-CONNECTION-STRING" --single-transaction -v ON_ERROR_STOP=1 -f restore.sql
```

Then delete `restore.sql`. Every backup run also practises this in a throwaway
database and compares the row counts, so a backup that can't be restored turns
the run red.

## 6. When something goes wrong

| Problem | Do this |
| --- | --- |
| A key leaked | Create a new one first (AI Studio, Supabase or Google Cloud), update the host, then delete the old one. Removing it from a later commit is not enough. |
| A release broke the site | Render → Events → Rollback, and Cloudflare Pages → Deployments → Rollback. Fix it on a branch. |
| Someone is abusing the app | Set `MAX_CONCURRENT_SESSIONS=1`, find them in Supabase → Authentication → Users and ban them. |
| `HTTP 404` or "model not found" from Gemini | Google retired a model. Update `GEMINI_LIVE_MODEL` using Google's deprecations page. |
| Data was lost | Restore the newest backup into a new project, then switch the URL and key on both hosts. |
| Personal data was exposed | Stop the leak, write down what happened and when, then check the legal deadlines for telling users and regulators. |

## 7. Before each release

- [ ] The GitHub checks are green.
- [ ] Two test accounts can't see each other's history.
- [ ] Without signing in, no conversation starts.
- [ ] `git status` shows no `.env` file.
- [ ] The privacy page is still true and shows a contact address.
