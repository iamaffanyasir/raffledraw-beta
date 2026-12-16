# Raffle Draw (three.js + Supabase)

A 3D raffle draw for events. A TV on the wall shows a glass box full of folded tickets. A staff member presses **DRAW** on a tablet. The TV zooms in, shuffles the tickets, lifts one out, unfolds it, and shows the **winner's badge**: a random attendee from the Eventegration attendee list, with their name, designation, company, country and role. There are no prizes.

| Page | Device | What it does |
|---|---|---|
| `/` (`index.html`) | TV, full screen | No buttons. Plays each draw, shows the result for a few seconds, then resets by itself. |
| `/kiosk` (`kiosk.html`) | Staff tablet | Big DRAW button, last winner, "Winner not here? Redraw". Staff menu: press and hold the **RHIC logo for 7 seconds**, then enter the PIN (default `1234`). There is no visible settings button. |

## How it works

- **The database decides everything.** `raffle_draw()` (a Supabase database function) picks a random attendee from the roles that are switched on who has not been drawn before, and saves the draw, in one locked step. Two taps cannot make two draws, and reloading a page changes nothing.
- **Each attendee can win once.** Anyone drawn before, including winners marked "not here", is never drawn again.
- **Live link.** The TV hears about a new draw instantly (Supabase Realtime). It also checks every 4 seconds, so a dropped connection never loses a draw. The dot in the TV's bottom-left corner is green when live, amber when polling, and red when offline.
- **One draw at a time.** The tablet's button stays locked until the TV has finished showing the draw. If the TV is closed or crashed, the tablet says "TV not connected" and refuses to draw. A draw stuck on a crashed TV stops blocking after the reveal time plus 45 seconds.
- **Redraw.** If the winner isn't there, press **Winner not here? Redraw** on the tablet. The person is marked absent, and someone else is drawn.
- **Attendees** come from the Eventegration attendee directory (`GET /app/attendees`) through the `eventegration` Edge Function. That function signs in to Eventegration with a staff attendee's login. The login token stays in the database, never on the tablet.

## Setup (once)

### 1. Supabase
1. In the Supabase dashboard, open **SQL Editor**, paste [`supabase/migrations/0001_raffle.sql`](supabase/migrations/0001_raffle.sql) and run it. Then do the same with [`supabase/migrations/0002_badges.sql`](supabase/migrations/0002_badges.sql) and [`supabase/migrations/0003_reset_fix.sql`](supabase/migrations/0003_reset_fix.sql) and [`supabase/migrations/0004_draw_limit.sql`](supabase/migrations/0004_draw_limit.sql), in that order. 0004 adds **Number of draws** (staff menu → Settings, default 2): once that many winners are drawn, DRAW stays locked until **Clear winners**. Redraws for absent winners do not count. Then run [`supabase/migrations/0005_fair_draw.sql`](supabase/migrations/0005_fair_draw.sql) for **provably fair mode** (step 5), and [`supabase/migrations/0006_workshops.sql`](supabase/migrations/0006_workshops.sql) for the **17 December workshops** and **one entry per person** (then redeploy `eventegration`).
2. In **Authentication → Users → Add user**, create one device account with the email `<username>@raffle.local`, for example `rhic@raffle.local`, and a strong password. Tick **Auto confirm**. The TV and tablet then sign in with just the username (`rhic`) and the password. The domain is `loginDomain` in `config.js`; typing a full email also works.
3. In **Authentication → Sign In / Providers**, turn **off** "Allow new users to sign up".
4. Deploy the Edge Function with **JWT verification off**:
   - CLI: `supabase functions deploy eventegration --no-verify-jwt --project-ref nzzsztakkwmolehwtaom`
   - or in the dashboard, **Edge Functions → Deploy a new function → Via Editor**: name it `eventegration`, paste [`supabase/functions/eventegration/index.ts`](supabase/functions/eventegration/index.ts), deploy, then in its **Details** turn off "Verify JWT".
5. **Provably fair draw.** Deploy a second Edge Function the same way, named `fairdraw`, from [`supabase/functions/fairdraw/index.ts`](supabase/functions/fairdraw/index.ts), with "Verify JWT" off (CLI: `supabase functions deploy fairdraw --no-verify-jwt --project-ref nzzsztakkwmolehwtaom`). It needs no secrets. With it, each draw uses the next public random number from [drand](https://drand.love) and a locked, fingerprinted list, so anyone can check the result afterwards with [`verify.html`](verify.html). See [docs/FAIRNESS.md](docs/FAIRNESS.md). Without the function, switch **Provably fair draw** off in Settings, or DRAW will fail.

`config.js` holds the project URL and the **publishable** key. Never put the secret (service-role) key in this project.

### 2. Eventegration
- **Attendees API (recommended).** Ask the organiser for an **API key** for the event (scope `registrations:read` only). Put it in Supabase under **Edge Functions → Secrets** as `EVENTEGRATION_API_KEY`, so nothing has to be pasted on the tablet (pasting it in the tablet's Eventegration tab also works, and wins over the secret). Never put it in `config.js` or the code: the pages are public. The key needs:
  - the roles that should be in the draw;
  - presence **printed** (only people whose badge was printed, that is, who came) or **all** (then you choose on the tablet);
  - the fields id, full name, designation, company, country and email. The email is only turned into a one-way code (to count a person in two lists once) and never stored; mobile is never read.
  - the 17 December workshops (add-ons). They are listed in the Edge Function (`WORKSHOPS`), from the organiser's Raffle Draw API guide; workshops of other days are not downloaded. Every list is read with `confirmed=true`.
- **Older way, without a key.** The organiser publishes each role to the attendee directory, and a staff attendee signs in with an email code or password. Crew, staff and organiser roles cannot sign in. This way cannot tell who came, so everyone registered is in the draw.

### 3. Tablet staff menu (hold the RHIC logo 7 seconds, then the PIN)
1. **Eventegration** tab: enter the event ID, then **Save & check**. Paste the API key and **Save key**. Under **Who can win**, keep **Badge printed** (or pick another) and **Save**.
2. **Roles** tab: **Refresh attendee list**, then switch each role on or off. Under **17 December workshops**, **Include workshop attendees** (on by default) adds everyone with a confirmed workshop registration, badge or not, with a switch per workshop. After the event, **Delete attendee data** removes every attendee (the winners list stays). Each role shows who it includes, for example "badge printed only". Refresh again just before the draw: people join the list as their badges are printed. Role switches are kept across refreshes.
3. **Winners** tab: the list of winners, **Export CSV**, and **Clear winners** to start over. Under **Provably fair**: **Lock the list now** (the TV then shows the fingerprint, for a witness to note before the first draw; otherwise the first DRAW locks it), **Download audit file** after the draw, and **Check an audit file** (opens verify.html). The witness form is [docs/RHIC-Raffle-Witness-Certificate.pdf](docs/RHIC-Raffle-Witness-Certificate.pdf).
4. **Settings** tab: number of draws, **Provably fair draw** (on by default), change the PIN, how long the TV shows each result, and how the winner's name is shown.

## Run it
Double-click `start.bat`, or run `node server.js`. It prints the TV and tablet addresses, including the ones for other devices on the same Wi-Fi. Each device signs in once with the device account.

The pages are plain static files, so any static host also works (HTTPS recommended). Internet is required: Supabase is the link between the tablet and the TV.

**Devices:** TV mini PC: `chrome --kiosk --autoplay-policy=no-user-gesture-required http://<host>:8080/`. Tablet: Fully Kiosk Browser (Android) or Guided Access (iPad) on `http://<host>:8080/kiosk`.

## Event text
Edit [`event.js`](event.js) for the title on both screens and the line printed at the bottom of the badge.

## Files
```
index.html, main.js, style.css   TV page (three.js scene)
kiosk.html, kiosk.js, kiosk.css  tablet
backend.js                       Supabase connection, device sign-in, live updates (shared)
badge.js                         the winner badge, drawn on TV and tablet
fair.js, verify.html             provably fair rule + the public check page
config.js                        Supabase URL + publishable key
event.js                         event title + badge footer
supabase/migrations/             database tables, security and draw functions
supabase/functions/eventegration Edge Function: Eventegration sign-in + attendee download
supabase/functions/fairdraw      Edge Function: provably fair draw with drand
docs/                            fairness statement, witness certificate
server.js, start.bat             tiny local web server
```

## Assets
- three.js r170 (MIT), supabase-js 2.120 (MIT), both stored locally in `vendor/`
- Wood textures and the `royal_esplanade` HDR environment map from the three.js examples
- Archivo and Inter fonts, as used on rhicoman.com (SIL Open Font License)
- Sounds are generated in the browser with Web Audio
