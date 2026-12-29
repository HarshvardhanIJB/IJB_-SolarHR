# Dev site on Railway (free plan)

A hosted copy of `main` that follows every push, so you can watch progress without running anything,
and two or three HR people and a few test candidates can click through it and leave suggestions.

> **Only invented data belongs on this site.** It is a demo: statutory values in it are unverified and
> security hardening has not been done. Never put a real person, a real salary, a real Aadhaar, PAN or
> bank number, or any file from `data/private/` on it. Anyone who has the address and the site password
> can sign in as any of the demo people, by design.
>
> **Demo mode only runs on a database that was empty when it was first used.** The first release with
> `DEMO_MODE=true` marks its database as a demo (a row in `demo_database_marker`), and only if that
> database holds no organisation, person or login. A release with `DEMO_MODE=true` against a database
> that has data and no mark is refused before it changes anything; the web app and the worker refuse to
> start with `DEMO_MODE=true` on an unmarked database. So use the new, empty `Postgres` service this
> checklist creates, and never point a demo at a database that holds real data.

Everything below is done in the Railway dashboard. Nothing in this checklist needs a credit card. Allow about fifteen minutes.

## What you are setting up

| Part                                                      | What it is                                                      |
| --------------------------------------------------------- | --------------------------------------------------------------- |
| `web` service                                             | The website. Built from `Dockerfile.web`. Public address.        |
| `worker` service                                          | Background jobs (reminders, expiry, PDF letters). `Dockerfile.worker`. No public address. |
| `Postgres` service                                        | The database.                                                   |
| `Bucket`                                                  | File storage (uploaded documents, generated PDFs).              |

That is exactly three services (the free plan allows three) and one bucket (it allows one).

**Why it can live on the free plan.** Railway puts a free service to sleep after 5 to 10 minutes
without outbound network traffic, and wakes it on the next request. So the site is built to be silent
when nobody is there: with `QUIET_WHEN_IDLE=true` the web app keeps no database connection open and
sends nothing, and the worker stops all polling and closes its connections five minutes after the last
visitor (the web app tells it "someone is here" while people use the site). Then all three services
sleep, and you pay nothing while they do. See "How much it costs" below.

## 1. Accounts

1. Sign in at railway.com with the GitHub account that has access to this repository. Railway needs a
   GitHub account with contributor access to the repository for deploy-on-push to work.
2. Verify your Railway account if it asks. An unverified account runs as a "Limited Trial" with
   restricted network access and no buckets, which will not work for this site.

## 2. Project and services

1. **New Project → Deploy from GitHub repo →** pick this repository. If it offers automatic settings,
   do not change anything. Rename the service to **`web`**.
2. In the project, **+ New → Database → Add PostgreSQL.** Leave its name as **`Postgres`**.
3. **+ New → GitHub Repo →** the same repository again. Rename this service to **`worker`**.
4. **+ New → Bucket.** Name it **`Bucket`**. (Railway picks the region; you cannot choose one on the
   free plan. That is fine for invented data.)

**Names matter, and your services may not be named exactly like this.** A reference such as
`${{Postgres.DATABASE_URL}}` or `${{worker.RAILWAY_PRIVATE_DOMAIN}}` only works when the name before
the dot is the service's **exact name as shown on the project canvas**, capitals included. If your web
service shows as `solarhrweb`, then `${{web.…}}` resolves to nothing. Either rename the service on the
canvas, or (simplest) **paste literal values** for `APP_URL` and `WORKER_URL`, as described in section 4.

**Railway stages every change you make** (variables, settings, the Serverless switch) and applies it
only when you press **Deploy** on the changes bar at the top of the project. Make all the changes in
sections 3 and 4, then press **Deploy** once.

## 3. Service settings (Settings tab of each service)

Each service builds its own file from the repository: `web` uses `Dockerfile.web` and `worker` uses
`Dockerfile.worker`, chosen by the variable `RAILWAY_DOCKERFILE_PATH` (section 4). Railway's dashboard may
still show the builder as "Railpack" or "Dockerfile" and may seem to change it back: ignore that field.
**The proof is the build log**, which starts with `load build definition from Dockerfile.web` (or
`.worker`). A build whose layers are all cached finishes in well under a minute: that is normal, not a
sign of the wrong builder. Leave **Custom Start Command** empty. Railway's "config as code" files
(`railway.json`) are being retired on 2026-12-01 and are not used.

**`web`**

- Source → **Branch connected to production:** `main` (this is what makes it redeploy on every push).
  Leave **Root Directory** empty (the build needs the whole repository).
- Variables → `RAILWAY_DOCKERFILE_PATH` = `Dockerfile.web` (it is in the variable list below).
- Deploy → **Pre-deploy Command:** `pnpm release`
  (migrates the database and, in demo mode, seeds the invented organisation; safe to repeat).
- Deploy → **Healthcheck Path:** `/api/health` (it answers "not healthy" if a variable is missing or wrong).
- Deploy → **Serverless:** switch **on**.
- Networking → **Generate Domain.** This is the address you share. Do this first: you need the address
  for `APP_URL` below.

**`worker`**

- Source → branch `main`, Root Directory empty.
- Variables → `RAILWAY_DOCKERFILE_PATH` = `Dockerfile.worker`.
- Deploy → **Serverless:** switch **on**. No domain, no pre-deploy command, no healthcheck path, no
  start command.
- Settings → Networking → **Private Networking** shows the worker's private address (a name ending in
  `.railway.internal`): you need it for `WORKER_URL` below.

**`Postgres`**

- Settings → **Serverless:** switch **on**, if the toggle is offered for the database. (The Free plan
  page says databases sleep like services; if you do not see a switch, nothing needs doing.)

The Serverless switch only takes effect after the service has been deployed once more; the first
deploys below do that.

## 4. Variables

Names only are in `.env.deploy.example`. Put the shared ones in **Project → Settings → Shared
Variables** and add them to both `web` and `worker`, or type them into each service. The `${{...}}`
values are Railway reference variables: type them exactly, including the `$`, the double braces and the
service name **exactly as it is on the project canvas** (section 2). **Paste literal values for
`APP_URL` and `WORKER_URL`**: `APP_URL` is the web service's address, for example
`https://solarhrweb-production-1a2b.up.railway.app` (no quotes, no trailing slash); `WORKER_URL` is
`http://` + the worker's private address (section 3) + `:8080`.

If a variable is missing or malformed, the web service, the worker and the pre-deploy step print one
block listing the variables by name (never their values) and stop, so Railway marks the deploy failed.
A value that looks like a reference that did not resolve (an empty host, `undefined`, a leftover `{{`) is
called out as such. Fix the variables named there and press **Deploy** again.

Secrets you make yourself (run each on your own machine; paste the result without quotes, never commit it):

| Variable                | Make it with                                         |
| ----------------------- | ---------------------------------------------------- |
| `BETTER_AUTH_SECRET`    | `openssl rand -base64 32`                            |
| `FIELD_ENCRYPTION_KEYS` | `echo "k1:$(openssl rand -base64 32)"`               |
| `BLIND_INDEX_KEY`       | `openssl rand -base64 32`                            |
| `WORKER_WAKE_TOKEN`     | `openssl rand -hex 24`                               |
| `SITE_PASSWORD`         | Choose one (at least 8 characters). Easy to say aloud. |

`FIELD_ENCRYPTION_KEYS` is `k1:` followed by the 44 characters `openssl` printed, as one value: paste
what the command printed, without the quotes around it.

Both services (`web` and `worker`):

| Variable                                                                 | What it is                                                               |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `APP_URL` = the literal address of the web service                       | The site's own address.                                                  |
| `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`                            | Database, over Railway's private network (`Postgres` = the database service's exact name). |
| `S3_ENDPOINT` = `${{Bucket.ENDPOINT}}`                                   | Storage address (`Bucket` = the bucket's exact name).                    |
| `S3_REGION` = `${{Bucket.REGION}}`                                       |                                                                          |
| `S3_BUCKET` = `${{Bucket.BUCKET}}`                                       |                                                                          |
| `S3_ACCESS_KEY_ID` = `${{Bucket.ACCESS_KEY_ID}}`                         |                                                                          |
| `S3_SECRET_ACCESS_KEY` = `${{Bucket.SECRET_ACCESS_KEY}}`                 |                                                                          |
| `S3_FORCE_PATH_STYLE` = `false`                                          | Railway buckets use virtual-host style addresses. (If the bucket's Credentials tab says path style, use `true`.) |
| `AUTH_ORG_SLUG` = `demo`                                                 | Which organisation people sign in to (the invented demo one).           |
| `BETTER_AUTH_SECRET`, `FIELD_ENCRYPTION_KEYS`, `BLIND_INDEX_KEY`         | Secrets above. Same value on both services.                              |
| `WORKER_WAKE_TOKEN`                                                      | Secret above. Same value on both: the web app uses it to wake the worker. |
| `QUIET_WHEN_IDLE` = `true`                                               | Go quiet when nobody is using the site (what keeps it free).             |
| `QUIET_IDLE_MINUTES` = `5`                                               | How long the worker keeps working after the last visitor.                |
| `DEMO_MODE` = `true`                                                     | Banner, codes shown on screen, "sign in as" panel, suggestions.          |

Only `web`:

| Variable                                                   | What it is                                       |
| ---------------------------------------------------------- | ------------------------------------------------ |
| `RAILWAY_DOCKERFILE_PATH` = `Dockerfile.web`               | Which Dockerfile to build.                       |
| `SITE_PASSWORD`                                            | The password the whole site asks for, once.      |
| `WORKER_URL` = `http://` + the worker's private address + `:8080` | Where the web app wakes the worker, privately (paste the literal address, section 3). |

Only `worker`:

| Variable                                       | What it is                          |
| ---------------------------------------------- | ----------------------------------- |
| `RAILWAY_DOCKERFILE_PATH` = `Dockerfile.worker` | Which Dockerfile to build.          |
| `WORKER_PORT` = `8080`                         | Port of the wake and health endpoint. |

Set the variables **before the first deploy** (and `DEMO_MODE` in particular): the web image reads it
while it is built, so that every page, including ones that would otherwise be prerendered, carries the
demo banner. Changing it later rebuilds the image, which Railway does when you press Deploy.

Never set `ANTHROPIC_API_KEY` on this site: in demo mode nothing is sent to any outside service.

## 5. Storage settings (browser uploads)

Uploading a document from the browser goes straight to the bucket, so the bucket must allow the site's
address (a CORS rule). **The release step sets it for you** on every deploy, for `APP_URL`, through the
storage settings the site already has: the release log says `storage upload rule: set` (or `unchanged`
on later deploys). Nothing for you to do.

If the log instead says `WARNING storage upload rule: failed ... the bucket refused the upload rule`,
the bucket did not accept the call, and uploads from the browser will not work until the rule is set by
hand (the rest of the site works). Once, on your own machine, with the AWS command line installed and
the bucket's values from Railway (Bucket → Credentials):

```bash
export AWS_ACCESS_KEY_ID=...        # from the bucket's Credentials tab
export AWS_SECRET_ACCESS_KEY=...    # from the bucket's Credentials tab
cat > cors.json <<'JSON'
{ "CORSRules": [ {
    "ID": "solarhr-app",
    "AllowedOrigins": ["https://YOUR-WEB-ADDRESS.up.railway.app"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
} ] }
JSON
aws s3api put-bucket-cors --bucket BUCKET_NAME --endpoint-url BUCKET_ENDPOINT \
  --cors-configuration file://cors.json
```

## 6. Deploy, and the first sign-in

On a first deploy the worker and the web service start together. The worker waits (it logs `waiting for
the release step to prepare the demo database`, checking every 30 seconds for up to 15 minutes) until the
web service's release step has prepared the database, then starts by itself; it does not restart in a loop.

1. Deploy `Postgres`, then `web` and `worker` (Railway deploys them when you add variables; click
   **Deploy** on each if it has not). The first build takes several minutes. The `web` deploy runs
   `pnpm release` first: you will see "migrating" and "demo ready" in its logs.
2. Turn the **Serverless** switches on (step 3) and redeploy each service once, so they take effect.
3. Open the web address. It asks for the **site password**. Then you land on the staff sign-in, with
   a **Sign in as a demo person** list underneath: pick **HR admin**.
4. From now on every push to `main` deploys by itself.

### How to confirm the first deploy worked

Open each service's **Deployments** tab → the latest deployment → the logs, and check:

1. **Build log** (both services) starts with `load build definition from Dockerfile.web` (worker:
   `Dockerfile.worker`). A first build takes several minutes; a rebuild whose layers are cached takes
   well under a minute.
2. **Pre-deploy log** (`web`, under **Deploy Logs**) shows `[release] database marked as a demo
   database`, `[release] migrating`, `[release] demo ready: ... staff second factor off`, then
   `[release] demo story (invented history)` followed by one `Demo story: <chapter>: ...` line per
   chapter and `Demo story: 12 of 12 chapters done in ... s` (see "The demo story" below).
3. **Web log** has no `> @solarhr/web` line (that line means a `pnpm start` script ran instead of our
   image) and shows `Ready in ...` then `[web] demo mode: database is marked as a demo database`.
4. **Worker log** shows `[worker] quiet mode: listening on :8080` and `[worker] ready`.
5. **The bare address** (the web service's domain, `https://…up.railway.app`) asks for the **site
   password** first, then shows the SolarHR welcome page.

### If something is not right

| What you see | What it means | What to do |
| --- | --- | --- |
| **Pre-deploy command failed** | The release step stopped. Its last line says why | Open the deployment's **Deploy Logs** and read the last `[release]` line: `STOPPED: configuration is wrong (...)` (fix the variables it names), `the database cannot be reached` (check `DATABASE_URL` and that `Postgres` is deployed), `refused by the demo lock` (the database already holds data: use a new empty one or turn `DEMO_MODE` off), or `a database migration failed` (the error is printed just above). Paste that line when asking for help. |
| A value shows "looks like a Railway reference that did not resolve", or Railway says `undefined.RAILWAY_PUBLIC_DOMAIN` | A `${{name.…}}` reference names a service that does not exist under that exact name (your services may be called something else on the project canvas) | Paste the literal value instead: the web address for `APP_URL`, `http://` + the worker's private address (worker → Settings → Networking → Private Networking) + `:8080` for `WORKER_URL`. For `${{Postgres…}}` / `${{Bucket…}}`, use the exact names on the canvas. Press **Deploy**. |
| The bare address opens the design showcase, or a page with no password prompt | The variables are not on the **web** service, or were typed but not deployed (Railway stages changes until **Deploy** is pressed) | Check the web service's Variables tab (`SITE_PASSWORD`, `DEMO_MODE` and the rest), press **Deploy** on the changes bar, and open the address again. |
| The web or worker deployment fails and its log starts with a block "SolarHR … cannot start: configuration problem" | A variable is missing or malformed; the block names each one (never its value) and what is expected | Fix those variables on **that** service and press **Deploy**. Common causes: a stray quote around a value, a `$` missing from a `${{...}}` reference, a service name typed with different capitals. |
| The worker log says `waiting for the release step to prepare the demo database` | Normal on the very first deploy: the worker is up before the web service's pre-deploy step has finished | Nothing. It checks every 30 seconds for up to 15 minutes and starts by itself. If it gives up, redeploy the worker after the web deploy has finished. |
| Every page says "Internal Server Error" (or the health address answers 500) after the site was idle, and the web log shows `database not answering yet, trying again` or `Error: An error occurred while loading instrumentation hook` with `ECONNREFUSED` or `ETIMEDOUT` | The web service woke before the sleeping database did. This version waits for the database for about 90 seconds on start-up and about 30 seconds on each request, and restarts itself if it still cannot connect (the log then ends with `[web] stopping: the database did not answer ...`). An older version could be left running but broken | Restart the web service (Deployments → the three dots → **Restart**), or press **Deploy** again. If it keeps happening, turn **Serverless off for the Postgres service** so the database stays up (it then uses more of the $1; see section 9). `https://<your site>/api/health?deep=1` shows the database's true state: `{"ok":true,"database":{"ok":true,...}}` once it answers. |
| The build log does not start with `load build definition from Dockerfile.web` and the web log shows `> @solarhr/web start` | The build was not our Dockerfile | Check that `RAILWAY_DOCKERFILE_PATH` is on that service (its Variables tab), that **Root Directory** is empty and the branch is `main`, and press **Deploy** again. |

### The demo story (months of invented history)

After the demo seed, the release step runs the **demo story** (`packages/modules/demo/src/story`):
ordered chapters that give the invented company about 36 people and three months of history, made
through the product's own services by the demo people (a second person approves everything), so every
screen has something to show and every demo role finds work waiting. It runs only with
`DEMO_MODE=true` and only on a database marked as a demo; anywhere else it refuses before reading
anything.

- **Log lines.** One per chapter, in order: `Demo story: people: 26 people added, 26 seats added, ...`,
  `Demo story: time: 6 periods closed, ... punches added, ...`, `Demo story: pay: 4 runs paid, 2 runs
  locked, 2 runs made`, and so on, then `Demo story: N of N chapters done in S s`. A later deploy says
  what it kept (`runs kept`, `periods kept`) and adds only what time explains. A part it skipped (for
  example because a reviewer already decided something it would have) is its own line
  `Demo story: <chapter>: skipped <what> (<why>)`.
- **A failed chapter** is reported like a failed seed step: `Demo story: <chapter>: FAILED (continuing):
  <error>` and, at the end, `[release] DEMO STORY: some chapters failed (continuing ...)`. Chapters that
  need it say `not run: it needs <chapter>`. The site still goes live; `DEMO_RESET` gives a clean
  database if a reviewer's changes keep a chapter from running.
- **Today** is the organisation's date at release time. The history is the three months before today's
  month: attendance periods closed, payroll paid (the two oldest), locked (the newest), and today's month
  open with a draft run. Each later deploy tops up what time moved: attendance up to yesterday, and once
  a month has ended its period closed and its payroll run made, the month before it paid. Nothing
  already written is rewritten.
- **The first deploy takes two steps.** Some documents are PDFs that only the worker draws (it has a
  browser; the release step has none). On the very first deploy the story stops where it needs one and
  says so in plain words, for example `Demo story: hiring: ...; offer letters are waiting for the worker
  to draw them; the next deploy sends the offers and continues with onboarding and joining`. Then:
  1. let the deploy finish and open the site once (that wakes the worker, which draws the letters
     within a minute or two);
  2. press **Redeploy** on the `web` service once. The story continues where it stopped, with every
     date where the first deploy meant it to be (each storyline keeps its own first day).
  The two joiners (the joiners chapter) may need the worker to wake **twice**: first for their offer
  letters, then for the undertakings they sign before joining. Then open the site and press
  **Redeploy** a second time: the joiners appear after the second Redeploy (their joining day is moved,
  if needed, to the first day whose attendance period and pay month are still open, and the deploy log
  says so). Nothing else in the story waits for them.
  What waits for the worker and what does not: **offer letters** (the story waits for them),
  **appointment and confirmation letters, joining documents and movement letters** (drawn by the
  worker; the screens say "being prepared" until then, nothing waits), **payslip PDFs and the
  settlement statement** (the figures, register and journal are there at once; the PDFs follow when
  the worker wakes). **Bank files** are text files the story makes itself: nothing waits.
- **What visitors change stays changed.** The story decides, pays, closes or recreates only what it
  made itself, found by its own keys: its own leave, corrections, holds, awards, settlement, exits and
  bonus run. A request a visitor opened, a person a visitor added, an exit a visitor withdrew or
  rejected are left exactly as they are. Where something of a visitor's stops a month from being
  closed or paid, the chapter says so (`Demo story: time: ...; attendance from <month> waits for HR:
  ...`, `Demo story: pay: ...; the <group> run of <month> waits ...`) and waits; HR finishes it on the
  site, or `DEMO_RESET` starts clean.
  Once a visitor adds an employed person or leaves such a request open and nobody finishes it, every
  later month of the story waits too, so the site slowly falls behind the calendar. The remedy is the
  reset (section 8). **A reset wipes everything, reviewers' suggestions included: export the
  suggestions first** (Demo suggestions → Export).
- **One story at a time, at most ten minutes.** A second release that starts while a story still runs
  says `another story run is in progress` and does nothing. A story that runs past ten minutes is
  stopped (`[release] DEMO STORY STOPPED after ten minutes (continuing)`); every step it finished is
  kept, and the next deploy goes on from there.
- **After 31 March 2027** the demo rule packs end: the pay chapter stops at the first month they do not
  cover (`the <group> run of <month> waits for rule packs that cover it`), leaving that run a draft;
  the first deploy after new packs computes it. Nothing is marked failed for this.
- **Never set `DEMO_STORY_TODAY` or `DEMO_STORY_RENDER` on the hosted services.** They are for tests
  and local runs: a date later than the real one is refused unless the story may draw PDFs itself,
  and the hosted release container has no browser to draw them.
- **Switch it off:** set `DEMO_STORY` = `false` on `web` and deploy (the log says `demo story: switched
  off`). Remove the variable to switch it on again.
- **Where the rules end.** The demo income-tax pack ends on 31 March 2027: from April 2027 the pay chapter
  stops at the first month it cannot compute and says so. Add the 2027-28 packs to go further.

To run the story by hand on a local demo database (one made by `pnpm --filter @solarhr/module-demo
e2e:prepare`, or any database a demo release marked): `DEMO_MODE=true pnpm demo:story`. Pin its date
with `DEMO_STORY_TODAY=YYYY-MM-DD`; `DEMO_STORY_RENDER=true` lets it draw offer letters itself (needs the
Playwright Chromium); `DEMO_STORY_DEBUG=true` prints the full error of a failed chapter.

## 7. Inviting a reviewer

The address to share is the web address followed by `/staff/sign-in` until a deploy that includes the new
front page is live; after that the plain web address works (it offers staff sign-in, candidate sign-in and
the open positions).

Send them the web address and the site password, and nothing else. They pick a role from the list on
the sign-in screen (or, for the candidate side, open **Applying for a job? Sign in with your phone**,
type any phone number and use the code that appears on the screen). Every screen shows a **Suggest a
change** button. Their suggestions appear for HR admins under **Demo suggestions** (newest first, with
the page, the role and the time, a page filter, an export and "Mark as noted").

To change the site password: change `SITE_PASSWORD` on `web`. Everyone has to enter it again.

## 8. Resetting the demo data

A reviewer who adds records of their own (a new legal entity, say) can make one demo seed step refuse to
run on the next deploy. The deploy still goes ahead and the release log says `SEED FAILED (continuing)`.
A reset gives a clean demo database again.

On `web`, add the variable `DEMO_RESET` = `true` and redeploy. The release step empties the database
and seeds the invented organisation again. **Then delete the variable**, or the next deploy will empty
it again. (It only works while `DEMO_MODE` is `true` and only on a database marked as a demo: it refuses on any
other, before it deletes anything.)

## 9. How much it costs, how much of the $1 is used, and what happens when it runs out

**Estimate (measured here, priced at Railway's listed rates: memory $10 per GB-month, CPU $20 per
vCPU-month, taken as 720 hours).** Measured with the real images limited to 0.5 GB each:

| Part       | Working memory                                         | CPU while awake                 |
| ---------- | ------------------------------------------------------ | ------------------------------- |
| `web`      | 140 MB idle, 208 MB while loading pages (about 245 MB with file cache) | about 0.01 vCPU |
| `worker`   | 213 to 222 MB while running; about 232 MB while it computes a payroll run (7 people, 4.6 s); about 266 MB while it renders a PDF (the browser is closed afterwards) | about 0.02 vCPU polling |
| `Postgres` | assumed 150 MB (not measurable here)                   | assumed 0.01 vCPU               |

All three awake cost about **$0.009 to $0.011 per hour** (memory $0.0079 to $0.0097, CPU about $0.0011).
The volume (0.5 GB, $0.15 per GB-month) is about $0.08 a month, the bucket and network are cents or
less. So **about $0.92 of the $1 buys roughly 85 to 100 hours of everything being awake each month.**

What counts as "awake" is longer than the time people spend: after the last click the web app stays
awake 5 to 10 minutes, the worker works 5 minutes more and then needs 5 to 10 minutes to be put to
sleep, and the database sleeps 5 to 10 minutes after the worker stops. Count about **11 minutes of
extra awake time per burst of use.** For example, two bursts a day on 22 working days, 3 hours of use
a day in total, is 66 hours of use plus 8 hours of tail: about 74 awake hours, about $0.70. Four hours
a day in two bursts is about 96 hours: right at the limit. Many short visits cost more than a few long
ones (six 20-minute visits a day is 44 hours of use but about 68 awake hours).

Assumptions: the three services are awake together; every visit starts a fresh tail; nobody keeps working
through the tail (screens that refresh themselves, such as the organisation chart and the hiring board,
stop refreshing after 3 minutes without a mouse, key or touch and when the tab is in the background, so
a forgotten tab no longer keeps everything awake; the next input resumes them); memory
is billed on what the container actually uses. Railway's own numbers decide: check them (next point).

- Railway dashboard → **Usage** (workspace or project; usage is listed per service, with the amount
  against your included $1). Check it after the first few days.
- When the $1 is used up, **your services stop until the next billing month** (or until you upgrade).
  The database volume and bucket files are kept; bucket access is paused meanwhile. Nothing is lost,
  and no card is charged on the free plan.
- To see what is eating usage, look at the logs: a service that never goes quiet shows no
  `quiet:` lines (below), and Railway's usage graph shows it running around the clock.

### Seeing that it is working

In each service's logs:

- worker: `[worker] quiet: no activity for 5 min; polling stopped and database connections closed (the worker and the database can sleep)` when it goes quiet, and `[worker] waking (wake call): starting queues and catching up` then `caught up: ran N sweeps for whatever fell due` when someone arrives.
- web: `[web] database connections: 0 (idle)` a few seconds after the last request, `[web] database connections: opened (active)` on the next one, and `[web] active: told the worker someone is here` when it wakes the worker after a quiet spell.
- Railway marks a sleeping service as "Sleeping" on the project canvas.

The first visit after a quiet spell is slow (the website, the worker and the database each wake up) and
may briefly show an error page: wait ten seconds and refresh.

## If the build fails on Railway

`next build` of the web app needs a Node heap of more than 4 GB since December 2026 (the Dockerfile
allows it 8 GB) and a machine with the memory to match; how much Railway's free plan gives a build is
not known. If the free plan cannot build it (the deploy log ends with `JavaScript heap out of memory` or
the build is killed), build the two images on GitHub instead, where the runners have 15 GB, and point
Railway at them. Nothing runs on GitHub unless you start it.

1. On GitHub: the repository's **Actions** tab → **Dev site images** → **Run workflow** (leave "demo
   mode" ticked) → wait for both jobs (`web`, `worker`) to finish. They push
   `ghcr.io/<owner>/<repo>-web` and `ghcr.io/<owner>/<repo>-worker` (all lower case), built for amd64.
2. Let Railway pull them. The images contain the source code, so by default they are private: either
   (a) on GitHub open your profile → **Packages** → each image → **Package settings** → **Change
   visibility** → Public (fine only if the code may be public), or (b) create a GitHub personal access
   token with the `read:packages` permission and give it to Railway in the next step.
3. In Railway, for **`web`**: Settings → Source → **Disconnect** the repository → **Connect Image** →
   `ghcr.io/<owner>/<repo>-web:latest` (for (b) add your GitHub user name and the token as the registry
   credentials). Do the same for **`worker`** with the `-worker` image. Delete the
   `RAILWAY_DOCKERFILE_PATH` variable on both. The pre-deploy command (`pnpm release`), the healthcheck
   path, the variables and the Serverless switch stay as they are.
4. Deploy each service. An image source does not redeploy by itself when a new image is pushed: after
   each **Run workflow**, press **Redeploy** on `web` and `worker` (or let Railway pull `latest`).

Going back to building on Railway: Source → Disconnect image → connect the repository again.

## 10. If the free plan is too tight

Move the same project to **Hobby** ($5 a month, with $5 of usage included): Workspace → **Billing**
→ upgrade. Nothing is rebuilt and nothing changes in the project. After that you may also switch
**Serverless** off on `web` (always on, no first-visit delay), choose a region and add a custom domain.

## Known gaps (not verified without a Railway account)

These were taken from Railway's documentation and could not be tried from here: that deploy-on-push is
available on the free plan (the documentation does not say otherwise); that the Serverless switch is
offered on all three services of a free project; that waking over the private network behaves as the
documentation says (its first request can fail with a 502, which is why the web app retries on the next
click); which Postgres version the template installs (the code is tested on 17); and the memory Railway gives a build on the free plan. `next build` of this app needs a Node heap of
more than 4 GB (the Dockerfile asks for 8 GB; in December 2026 its type check passed 4 GB on GitHub). If the web build is killed
for memory, tell me: the image can be built elsewhere (for example in GitHub Actions) and Railway told
to run that image instead.

The images were built and run for `linux/amd64` (what Railway runs), but only under emulation on an
Apple-silicon machine, which roughly doubles memory use and made the PDF render 15 times slower: there
the worker rendered a PDF (peak 440 MB with the single-process browser flags) inside the 512 MB limit, and the
release step peaked at about 600 MB (run with a 1 GB limit). On a real amd64 host expect the native numbers in the table above
(release about 310 MB, worker 266 MB while rendering). If Railway's 0.5 GB limit does kill the release
step or a render, say so: both have headroom to trim.

## Backup and restore (a real site)

In demo mode (`DEMO_MODE=true`) backups are off: the site holds invented people only. A real site backs
up every night and tests the restore. Nothing here depends on one host.

### What runs

One worker job, `backup.tick`, looks at the clock every quarter of an hour while the worker is awake, and once when it starts. It decides from **stored times** and the organisation's **own time zone** (never UTC by accident) what is due, and runs it in this order:

| What | Due when | What it does |
| --- | --- | --- |
| Nightly backup | at the **backup time** (setting, starts at 02:00) once a day, or at once when the newest good backup is more than 24 hours old | Dumps the database with `pg_dump` in one snapshot, pipes it straight through the sealer into a multipart upload (no plain dump is ever written to disk or held whole: the worker holds about one 8 MiB part at a time, so a large database does not need a large worker), stores it under `backups/` in the site bucket (and in the second bucket when set) with a manifest: migration level, row count of every table, audit-trail extent, checksum, key id and fingerprint. Lists every uploaded document object with size and checksum and copies new ones to the second bucket, then prunes old backups. |
| Restore test | at the **restore test time** (setting, starts at 03:00) once a day, or at once when the newest test is more than 24 hours old | Restores the newest backup into a scratch database named `solarhr_restore_<time>_<random>` (the sealed file is read a chunk at a time, opened and fed to `pg_restore`; nothing plain touches a disk, and a stream that ends before its last chunk's final flag fails the test and drops the scratch database), checks the migration level and every table's row count against the manifest, that one encrypted identifier opens with the site's keys, and that the audit trail is whole and still append-only, then drops the scratch database. |
| Watch | every look | Tells administrators (in the app and by email) when the newest good backup is more than 26 hours old or the last restore test failed. Each problem is said once. |

**A sleeping worker.** On a host that puts idle services to sleep, with the worker's quiet mode, nothing runs at 02:00 by itself. When the worker wakes it looks at once and runs whatever is overdue, so a worker that slept three nights makes one backup (not three) and one restore test when it wakes. The screen shows "overdue" from the stored times, not from a job that may also have slept. A failed night is tried again after an hour, not every minute.

The administrator's screen is **Settings → Backup and restore** (`/staff/settings/backup`): last backup (age, size, database version), last restore test and each check, uploaded documents (counts and total size only, never a name or a key), what is not set up, and the settings: how many daily, weekly and monthly backups are kept (starts at 7, 4 and 12; the newest backup and the newest one a restore test passed on are always kept) and the two times. Pruning deletes only objects that a backup run lists and whose key starts with `backups/`; it never lists or sweeps the bucket, and it never touches documents.

### Variables

Set on **both** `web` and `worker` (the web screen reads whether they are set; the worker uses them):

| Variable | What it is |
| --- | --- |
| `BACKUP_ENCRYPTION_KEY` | The backup key: `k1:` followed by `openssl rand -base64 32` (a bare key is `k1`). **Not stored in the database.** To change it, put a new entry in front (`k2:<new>,k1:<old>`): new backups use `k2`, older ones still open with `k1`, because every backup's manifest and header name the key id that sealed it. Drop an old key only when no backup you want to keep was sealed with it. |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_FORCE_PATH_STYLE` | A **second bucket**, ideally at another provider or in another region. All five of the first group or none. Dumps, manifests and new document objects are copied there. Without it the screen says so: the site bucket then holds the documents and the backups together, so losing it loses both. |
| `PG_BIN_DIR` (optional) | The folder holding `pg_dump` and `pg_restore` 17, when they are not in `/usr/lib/postgresql/17/bin` or on the PATH. The worker image installs PostgreSQL 17 client tools from the PostgreSQL project's repository (`Dockerfile.worker`); they must be at least as new as the server. |

A real site with no `BACKUP_ENCRYPTION_KEY` says so: the worker logs `backup: NOT CONFIGURED`, the screen shows "No backup key is set",
and the release log prints a loud warning (`releaseBackupWarning` in `@solarhr/module-backup`, called by the release step).

### Keep the keys somewhere other than the host

**The backup key and the field encryption keys (`FIELD_ENCRYPTION_KEYS`, with `BLIND_INDEX_KEY`) must be kept somewhere other than the host** (a password manager, a safe). A backup without the backup key cannot be opened; a restored database without the field encryption keys holds identifiers, bank details and pay nobody can read. If the host is lost, the keys on it are lost with it. Keep a current copy of each, and write down which key id is which.

### Restoring (a person does this; nothing in the product restores over the live database)

This works with the repository and the keys alone, when the site itself is gone. You need: this repository checked out and `pnpm install` run, the PostgreSQL 17 client tools (`pg_restore`), the downloaded `dump.shrbak` and `manifest.json`, the backup key, and an **empty new database** on a PostgreSQL 17 server.

1. Decide what you are restoring and why. Stop the `web` and `worker` services if they are still running, so nothing writes while you work.
2. Find the backup (`backups/<time>-<id>/dump.shrbak` and `manifest.json`) in the site bucket or the second bucket and download both.
3. Check the file: its SHA-256 must equal `dump.checksum` in the manifest (`shasum -a 256 dump.shrbak`).
4. Make an empty database: `createdb solarhr_restored`.
5. Decrypt and restore in one step, giving the target address in the environment (it holds a password, so it is never a command-line argument): `BACKUP_ENCRYPTION_KEY='k1:…' RESTORE_TARGET_URL='postgres://USER:PASSWORD@HOST:5432/solarhr_restored' pnpm --filter @solarhr/module-backup restore-backup dump.shrbak manifest.json`. A dump holds no roles but its grants and row-level-security policies name them, so on a fresh server the command first creates the application role `solarhr_app` (if missing), makes the connecting user a member of it, and creates a role of the name the old site connected as (the manifest's `ownerRole`), then restores. The connecting user needs the right to create roles. It refuses a database that already holds tables, and it never touches `DATABASE_URL`. `RESTORE_TARGET_URL` is read only by this restore command (never set it on `web` or `worker`). A test restores a backup onto a second, empty server this way in GitHub's checks: its address is `RESTORE_SERVER_URL`, set only in the `tests` job of `.github/workflows/check.yml` for that test (it is not a site setting and nothing in the product reads it; the test skips when it is unset). (To only decrypt, for example to inspect the dump: `pnpm --filter @solarhr/module-backup open-backup dump.shrbak restore.dump`.)
6. Compare with the manifest: the migration level (`select count(*) from drizzle.__drizzle_migrations`), a few row counts, and one person's record on screen later.
7. Point `DATABASE_URL` of `web` and `worker` at the restored database (keep the old one until you are sure), keep `FIELD_ENCRYPTION_KEYS` and `BLIND_INDEX_KEY` as they were, start the services, sign in, open the backup screen.
8. Uploaded documents are in the bucket, not the dump: if the bucket was lost, copy the objects back from the second bucket (same keys).
9. Write down what happened and when, and run **a backup straight away**.

### Nightly replica: what to ask of a host

A nightly dump protects against loss and mistakes with up to a day of data at risk. A replica shortens that and is a hosting feature, not something this product builds. When choosing a host ask:

- **Point-in-time recovery** (continuous archiving, WAL): the longest window offered and the price; can a recovery be made into a *new* database without touching the live one?
- **A read replica or standby** in another zone or region: automatic failover or manual, and how long a promotion takes.
- **Snapshots of the database volume**: how often, how long kept, and whether they are stored away from the database's own disk.
- **Bucket versioning and cross-region copy** for the document bucket (so a deleted or overwritten document can be recovered), or at least a second bucket the product can copy to (it already does, with `BACKUP_S3_*`).
- **Which PostgreSQL version** runs and when it is upgraded: the worker's client tools must match.
- **Whether the database role may create databases** (the restore test makes and drops a scratch database; without it the test fails with a clear message and a person must test by hand).
- **Egress and storage prices** for a nightly dump of a few hundred MB.

## Go-live checklist (bringing the company's records in)

**Settings → Go-live checklist** (`/staff/settings/go-live`, HR administrator and administrator) lists the imports in their order. Each step has a state (not started, dry run clean, awaiting approval, committed), who uploaded and who approved it, and says what it still needs (seats, leave types, a salary structure in force, a pay group) with a link to the screen that makes it.

1. **Organisation and positions**: the hierarchy import (its own review and approval).
2. **People**: the existing import page for `people.employees`, listed as it is (no approval is added to it).
3. **Statutory identifiers**: the existing import page for `people.statutory`, listed as it is; each value waits for its own approval, as always.
4. **Leave balances**: `leave.opening`, one balance per person and leave type as of a date, the last day the earlier records cover (an entry of its own kind, never an edit). Accrual starts the day after and never backfills across it. Refused where the ledger already holds entries for that person and type; a mistake after it is corrected only by a balance adjustment, which has its own approval.
5. **Pay**: `compensation.pay_history`, pay by effective date against the grade's structure. The person who approves must hold the pay permission, can open the rows (each opening is audited), accepts every pay outside its grade's band row by row, or sends the file back.

6. **Logins for imported people**: not available yet (imported people have no sign-in; a separate part will add it).

How it works for leave balances and pay: download the template, fill it, upload it. The dry run reports every problem by row and column (and an annotated copy to download). A clean file is held as sealed rows (the file itself is never stored); the uploader sends it; **a second person approves it on the same screen** (or in the inbox), and only then do the rows go in, all or nothing. The same file is the same batch: uploading it again changes nothing. When a batch is committed, rejected or dropped, its sealed rows are blanked, and a file uploaded and never sent is blanked after 14 days by a daily sweep. The totals card beside the steps (headcount by department, people whose seat has no reporting line, leave days by type, total monthly gross) is to be compared with your earlier records before going live; the pay total shows only to someone who may see pay.

**Pay and tax so far this year**, for a company that starts part-way through a tax year: payroll brings them in (Payroll → Opening pay, also shown on the go-live checklist) and a second person approves. Until a person is accounted for, their tax is not worked out.

**Check when loans and benefit policies are brought in:** enter only what is still owed after the earlier payroll tool's last deduction. A pay run here takes no instalment or premium for a month that was brought in, but it stays due and the next run takes it. For example, a ₹60,000 advance at ₹5,000 a month, of which the earlier tool took April, May and June, is entered as ₹45,000 owed with the first instalment in July. Entered with June still due, June's ₹5,000 is taken a second time.

Not covered: the company's own employee codes (codes are issued from the number sequence; imports find people by work email or code).

## 11. A real site (real staff, `DEMO_MODE` off)

> **Not usable beyond setting up until user and role administration exists.** After setup there is
> one administrator and no screen creates another staff login or gives anyone a role (joining gives
> new staff only the employee role). Every approval needs a second person, so none can complete, and
> nobody holds the HR or payroll reveal permissions. This is a separate package.

A real site uses the same services and variables as the dev site above, with these differences. Nothing
invented ever reaches it: the release applies **reference data** only (role grants, approval workflows,
document types, letter and message templates, number formats, rule pack shapes, settings rows), once per
item, recorded in the `reference_ledger` table. A later release adds only what is new: a grant an
administrator removed stays removed, an edited template stays edited, an approved rule version and a
changed setting are left as they are. Each release that adds something writes one audit entry
(`reference.applied`) naming the keys it added; the release log prints counts by kind only.

### Variables that differ

| Variable | Real site |
| --- | --- |
| `NODE_ENV` | `production` |
| `DEMO_MODE` | `false` (or absent). `DEMO_RESET`, `DEMO_STORY` and `SEED_PASSWORD`: absent |
| `AUTH_ORG_SLUG` | your organisation's short name (lower case, e.g. `example`); the setup screen creates it |
| `SETUP_CODE` | **new.** A one-time code of at least 32 characters (`openssl rand -base64 32`), set only until setup is done, then deleted |
| `DATABASE_URL` | a new, empty database (never the demo's) |
| `FIELD_ENCRYPTION_KEYS`, `BLIND_INDEX_KEY`, `BETTER_AUTH_SECRET` | new values, never the demo's; keep a copy outside the host (losing them loses the encrypted fields) |

### First-release checklist

1. New empty Postgres and bucket; set the variables above (with `SETUP_CODE`), deploy.
2. The release log ends with `real site, not set up yet: open /setup on the site and enter the setup code`.
   It also names the message channels this site cannot use yet (`email, sms, whatsapp`: no provider is
   integrated). Staff sign in with password and authenticator app; phone codes are refused in words.
3. Open `https://<your site>/setup`. Enter the setup code, the organisation name, the first company (registered
   name, short code, PAN, registered address, state code, PIN code) and the first administrator (name, work
   email, optional mobile, password twice). It runs as one transaction: everything or nothing.
4. Sign in at `/staff/sign-in` with that email and password. The site asks you to set up an authenticator app
   before anything else (staff two-factor is on, and stays on).
5. Delete `SETUP_CODE` and deploy. Until you do, every release log warns `SETUP_CODE is still set after setup`.
   `/setup` already answers "not found" once used, whatever the variable says.
6. Each later release log says `real site: reference data: <n> added (<kind> <n>, …), <n> already there; demo
   data: none`.
7. Before the first real pay run: every statutory rule version arrives **unverified**. While a version it
   used is unverified, a real site cannot send a pay run, a final settlement or a bonus run on for checking
   or approval (the organisation setting `require_verified_rules`, turned on by setup). A shipped value
   counts as verified only when **two different people** have verified it in the rules studio, after the
   company's CA has confirmed it; a value entered on the site needs one person other than the one who
   entered it. (Until user administration exists there is no second person: see the note above.)

### What a real site starts without

Company policy and structure are entered by the administrator, never shipped: locations, departments, grades,
designations, cost centres, leave types and holiday calendars, shifts, pay groups, pay components and
structures, expense categories, asset types, and the first version of each policy pack (leave, attendance,
payroll, expenses, travel, settlements, compensation, period close, assets, offboarding). See
`docs/handoffs/reference-data.md` for which of these a screen or an import creates today.

### Refusals

- `DEMO_MODE=true` against a database that holds data and is not marked as a demo: refused before anything
  changes (the demo lock, unchanged).
- `/setup` on a database that holds an organisation, a person or a login, in demo mode, or on a demo-marked
  database: "not found"; the service behind it refuses as well.

## Messages: e-mail, SMS and WhatsApp

A real site sends nothing until a channel's variables are set, on **both** `web` and `worker`, with the same
values. They are read from the environment only: never put one in the database, a file in the repository or a
message. A demo site (`DEMO_MODE=true`) sends nothing whatever is set.

| Variable | What it is |
| --- | --- |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | your mail provider's SMTP submission: all four or none. `SMTP_FROM` is the sending address |
| `SMTP_PORT` | 587 if absent. 465 is TLS from the start; any other port must offer STARTTLS. The certificate is always checked |
| `SMS_GATEWAY_URL`, `SMS_GATEWAY_AUTH_VALUE` | your SMS gateway's `https` address and the value of its key header: both or neither |
| `SMS_GATEWAY_AUTH_HEADER` | the header's name, `Authorization` if absent |
| `SMS_GATEWAY_BODY` | `json` (`{to, templateId, variables, message}`) or `form` (`to`, `template_id`, `message`, `var1`…) |
| `SMS_GATEWAY_SUCCESS` | what an accepting reply looks like (below); the default is a message id in `id` |
| `WHATSAPP_GATEWAY_URL`, `WHATSAPP_GATEWAY_AUTH_VALUE`, `WHATSAPP_GATEWAY_AUTH_HEADER` | the same for WhatsApp |
| `WHATSAPP_GATEWAY_BODY` | `json`, `form` or `whatsapp-template` (the message shape of the WhatsApp Cloud API) |
| `WHATSAPP_GATEWAY_SUCCESS` | the same; the default is `id` (`messages.0.id` for `whatsapp-template`) |

**A message counts as sent only when the reply says so.** Ask your gateway what it answers when it accepts, and
set the rule to match: `id:data.messageId` (a message id at that place), `equals:type=success` (that field has
that value) or `text:OK` (a plain reply beginning with that word). A reply that does not match is shown as
"Not confirmed: the gateway's reply was not recognised", and the channel pauses.

**E-mail is not sent yet:** this version has no mail library, and the screen says "Cannot send yet".

How delivery behaves (**Settings › Company › Message delivery** shows each channel and its latest results):

- A channel that is not set up: its messages wait, and after 3 days are marked not sent.
- A refused recipient or message is not tried again.
- One message never stops a channel. It is paused when two different people's messages fail in a way that looks
  like the setup (or an outage), or when a test message fails. Administrators are told in the app, and again
  before waiting messages are dropped. An outage's pause ends after 15 minutes; any other ends with a good test.
- A send with no answer is tried once more with the same message id, then shown as "Not confirmed". A provider
  that ignores the id may deliver it twice.
- Nothing older than 3 days goes out. A waiting message can be marked as failed from the screen.
- A failed message can be sent again from the screen within 3 days.
- A screen that shows "Set up" reads the web service's variables. If messages wait more than ten minutes it says
  so: check that `worker` has the same values.
- SMS and WhatsApp go only with a template id registered on that screen for the message; otherwise they show
  "No template registered". Register the ids your DLT registration and WhatsApp account gave.
- **A channel is not ready until a test message has been confirmed.** After setting its variables, press **Send
  a test message to myself** and check that it arrived. If it fails as "not recognised", the card names the
  fields of the gateway's reply (never their values): set `…_GATEWAY_SUCCESS` to match and test again.

**Calendar addresses (off by default).** A system administrator can turn on "personal calendar addresses" at the
foot of Message delivery. A person can then turn on a calendar subscription on their Security page. Its address,
`/api/calendar-feed/<secret>/calendar.ics`, works without sign-in and without the site password, because
calendar apps can type neither. The host's request log records the address: treat those logs as private.
Turning the company switch off ends every address at once, and turning it on again brings none back. Whatever
signs a person's other devices out (a password reset, "sign out other devices", a change to their access,
leaving) ends their address as well.

## Staff calendars in Microsoft 365 (Teams)

A real site can write each person's approved leave, interviews and training into their own Microsoft 365
calendar. It writes nothing until a system administrator turns it on (**Settings › Company › Staff calendars**) and
the three variables below are set on **both** `web` and `worker`. A demo site never calls Microsoft.

| Variable | What it is |
| --- | --- |
| `MICROSOFT_TENANT_ID` | the company's directory (tenant) id |
| `MICROSOFT_CLIENT_ID` | the application (client) id of the app registration |
| `MICROSOFT_CLIENT_SECRET` | a client secret of that app registration (certificates are not supported yet) |

**Set-up, by the company's Microsoft 365 administrator.** Nothing below has been tried against a real tenant.

1. In the Microsoft Entra admin center, register an application (single tenant, no redirect address) and make a
   client secret. Note when it expires: writing stops that day until a new one is set.
2. **Do not** give the app the Graph permission `Calendars.ReadWrite` under "API permissions". A permission
   granted there reaches every mailbox, and Exchange's limit below cannot take it back.
3. Make a mail-enabled security group (or Microsoft 365 group) of the staff whose calendars may be written.
   Only direct members count; members of a group inside it do not.
4. In Exchange Online PowerShell (role group "Organization Management"), limit the app with **Role Based Access
   Control for Applications**. The ids are those of the app under **Enterprise applications**, not under App
   registrations:

   ```powershell
   New-ServicePrincipal -AppId <application id> -ObjectId <enterprise application object id> -DisplayName "SolarHR calendars"
   $group = Get-Group "<the group>"
   New-ManagementScope -Name "SolarHR staff calendars" -RecipientRestrictionFilter "MemberOfGroup -eq '$($group.DistinguishedName)'"
   New-ManagementRoleAssignment -App <application id> -Role "Application Calendars.ReadWrite" -CustomResourceScope "SolarHR staff calendars"
   Test-ServicePrincipalAuthorization -Identity <application id> -Resource <a member's address>
   ```

   A change takes 30 minutes to 2 hours to apply.
5. Set the three variables, restart both services, then press **Check with my mailbox** on the screen (your own
   mailbox must be in the group and your sign-in address must be your Microsoft 365 address).

The app calls only `login.microsoftonline.com` and `graph.microsoft.com`. A person's mailbox is their SolarHR
sign-in e-mail address. Every entry is marked private and carries no reminder, attendee or description.
