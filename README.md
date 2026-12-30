# On-Demand Cargo Transportation Platform

A working web implementation of the cargo transport platform, built from `On_Demand_Cargo_Transportation_PRD.md` v1.1 and the design in `On_Demand_Cargo_Transportation_TRD.md` v1.2.

All **backend** code is in `backend/`. All **frontend** code is in `frontend/`. Three web apps share one API:

| App | Link | Who uses it |
|-----|------|-------------|
| Launcher | http://localhost:3000/ | Links to all three apps |
| Customer (rider) | http://localhost:3000/customer/ | Book a tempo or pickup, track the driver, pay, rate, report a problem |
| Driver | http://localhost:3000/driver/ | Sign up as a driver, wait for admin approval, go online, see nearby customer requests on a map, accept trip offers, share live location, see earnings |
| Admin console | http://localhost:3000/admin/ | Dashboard, drivers, bookings, disputes, refunds, rate cards, config |

## Folder layout

```
backend/
  api/                 NestJS API (auth, catalog, fare, booking, dispatch, payment, rating, dispute, admin, config, db, chatbot)
    .env               MongoDB URL (MONGODB_URL) for the API; ignored by git
    .env.example       Template for the .env file
  validation/          Shared zod request schemas (@cargo/validation), used by the API
frontend/
  index.html           Launcher page
  landing.css
  shared/              Shared frontend code: tokens.css, ui.css, core.js (DOM helpers, session, OTP login form), map.js (Leaflet maps + address search), chatbot.js + chatbot.css (AI assistant widget)
  customer/            Customer app: index.html, styles.css, app.js
  driver/              Driver app: index.html, styles.css, app.js
  admin/               Admin console: index.html, styles.css, app.js
  design-tokens/       TRD 13.2 design tokens (JSON + CSS)
scripts/smoke.mjs      End-to-end HTTP smoke test against a running API
mobile/                Android APK wrapper: app/ (Java WebView app), build-apk.sh, cargo.apk, README.md
On_Demand_Cargo_Transportation_PRD.md
On_Demand_Cargo_Transportation_TRD.md
```

The frontend apps are plain HTML, CSS and JavaScript with no build step and no extra packages. The API serves the `frontend/` folder as static files. Each app calls `/api/v1` on the same server.

## Quick start

```bash
npm install
npm run build          # builds @cargo/validation, then @cargo/api
npm start              # API + all three apps on http://localhost:3000
npm test               # 52 unit/integration tests (vitest) on a MongoDB test database
```

Open **http://localhost:3000/** in your browser and pick an app. Use two browser tabs to try the full flow (customer in one tab, driver in the other).

### Run in Podman

```bash
bash scripts/podman-up.sh    # build the image, start MongoDB and the app
bash scripts/podman-down.sh  # stop the containers
```

Open **http://localhost:3000/**. This starts its own MongoDB container (`cargo-mongo`) with a local data volume, so it does not use the Atlas database in `backend/api/.env`. `NODE_ENV` is `development`, so the login code shows on the screen and no SMS account is needed. The admin login for `7995807245` works here too. You can also use `podman compose up -d --build` when a compose provider is installed. The image is built from `Containerfile`. Podman starts its Linux machine on first use.

The API stores its data in MongoDB Atlas. The connection URL is in `backend/api/.env` (key `MONGODB_URL`, database `cargo`). The API loads that file itself, so `npm start` works without extra setup. The database name is taken from the URL path; if the URL has no name, `MONGODB_DB` or `cargo` is used.

Optional: `npm run seed` adds only the catalogue data (categories and rate cards) without starting the server. On a live server, set `ADMIN_PHONE` before the first start to create the admin account for that phone. `npm run smoke` runs the API smoke test; it needs a fresh database (it fails on a database that already has data). Before `npm run smoke`, run `npm run reset -w @cargo/api` to clear the `cargo` database and load the test data again. `npm run purge-demo -w @cargo/api` removes the old demo users, drivers, vehicles, bookings and related rows from the live database.

Tests and the smoke test use the same cluster. `npm test` uses own databases named `cargo_test_*` and clears them at the start of every test; it does not touch `cargo`.

### Sign in

All apps use phone number + 6-digit code. Codes expire after 5 minutes; a resend is allowed after 30 seconds.

- **Live server (`NODE_ENV=production`):** the code is sent by SMS through Twilio. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM_NUMBER`. The API never returns the code.
- **Local development:** the code is printed in the server log as `[otp] <phone> -> <code>`. The API also returns `dev_code`, but the login screens do not show it.
- **Admin account:** set `ADMIN_PHONE` (and optionally `ADMIN_NAME`). The server creates or promotes that phone as an ADMIN on start.

The old demo accounts (`+911000000001` to `+911000000009`) are removed from the live database. They are only used by `npm test` and `npm run reset -w @cargo/api` on a local database.

Each app only accepts its own role. A rider cannot sign in to the driver app or admin console, and a driver cannot sign in to the customer app.

**Customer sign-up and sign-in:** the customer app has two tabs: **Sign in** and **New customer**. A new customer enters name and phone, verifies the OTP and the rider account is saved in the database. From then on the same number uses **Sign in** with a phone OTP. If the number is not registered, **Sign in** says so and offers **Create a new account**. If the number is already registered, **New customer** says so and offers **Sign in with this number**. Phone numbers may be typed with or without `+91` (a 10-digit Indian number gets `+91`). Accounts stay in the MongoDB database across server restarts. Seed and test rows are only added when missing; seed never deletes user accounts.

**New driver sign-up (admin approval):** in the driver app, tap **New driver**, fill in name, phone, vehicle type, vehicle number, licence number and (optionally) capacity, then verify the OTP. This creates a driver request with status `SUBMITTED`. The driver sees a **Waiting for admin approval** screen and cannot go online. After that, the driver signs in with the same number on the **Sign in** tab. The admin opens **Drivers** in `/admin/` (pending requests are on top), reviews the details and taps **Approve**. The driver screen updates by itself within 5 seconds and the **Go online** button appears. A rejected driver sees the admin's reason and can change the details and send the request again.

Seeded categories and rates: Furniture 3w/4w $3.00 + $1.50/km, Appliance 4w $5.00 + $2.00/km, Bulk 4w $8.00 + $2.50/km, General 3w/4w $2.00 + $1.25/km.

### Try the full flow (two tabs)

For a local demo flow, run `npm run reset -w @cargo/api` first to load the test data and start the server with `NODE_ENV` not set. Then read the login code from the server log. The steps below use the old demo accounts.

1. **Customer tab** (`/customer/`): sign in as Rider 2. On the route step, type a pickup address or tap a saved place, tap the map to set the drop-off pin (or type an address and pick from the list), then tap **Continue**. Pick **General**, pick **3-wheeler tempo**, tap **Get price**, check the fare sheet, then tap **Confirm booking**.
2. **Driver tab** (`/driver/`): sign in as Driver 1 (`+911000000003`), tap **Go online**. The map shows your position and pins for customer pickup requests near you. Within a few seconds a trip offer card appears with the fare and a 20-second countdown. Tap **Accept**.
3. In the driver tab, the trip steps move by themselves from the driver's live location. The app sends the phone location every 3 seconds (or use **Use my phone location** / tap the map to move the pin). The trip goes: accepted → on the way → **At the pickup point** when the driver is within 150 m of the pickup → **moving to drop-off** when the driver leaves the pickup area → **Trip complete** when the driver is within 150 m of the drop-off. Drivers do not tap step buttons and do not rate riders.
4. Back in the **customer tab** (it updates by itself), the trip screen has a **Live trip map** that shows the pickup, drop-off and the assigned driver's moving truck marker. The timeline steps also change by themselves from the driver's location. After completion, tap **Pay $…** (choose UPI, Card or Wallet), rate the driver, and tap **Report a problem** to open a dispute.
5. **Admin** (`/admin/`): sign in with `+911000000009`. The dashboard shows the booking and revenue plus a **Pending driver requests** card. **Drivers** lists new requests on top; **Approve** or **Reject** with a reason. Disputes shows the new report; use **Resolve** to test refund, warning or no action.

Cancelling also works: in the customer app, tap **Cancel trip** while a trip is requested or before the driver is en route for an automatic full refund. After en route, the cancellation goes to the admin refunds queue, and the 48-hour SLA sweep applies the 50% base-fare partial refund rule.

## AI assistant (hybrid RAG chatbot)

The chatbot from `PRD - AI Hybrid RAG Chatbot (Cargo Platform).pdf` and `TRD - AI Hybrid RAG Chatbot (Cargo Platform).pdf` is built into the API and appears in all three apps as a **Help** button (bottom right). It answers questions about platform policies and about the signed-in user's own bookings, and it shows a citation for every answer.

**How it works** (`backend/api/src/chatbot/`)

- `policy-corpus.ts` — grounded policy chunks for FR-02, FR-04, FR-05, FR-08, FR-16, FR-20, driver and payment rules, plus the error-code glossary (`VEHICLE_TYPE_NOT_ALLOWED`, `ESTIMATE_EXPIRED`, ...).
- `retrieval.service.ts` — hybrid search in the `rag_chunks` collection: dense candidates from stored embeddings (cosine, top 20) and sparse BM25 candidates over stored terms (top 20), merged with reciprocal rank fusion (k = 60), top 5 chunks. Global policy rows have `tenant_owner_id = null`; booking, payment, refund and dispute rows carry the user id, so the tenant filter runs before ranking.
- `chatbot.service.ts` — sessions, messages, feedback, rate limit (10 questions a minute for riders and drivers, 60 for staff), the booking corpus rebuild (last 10 bookings with event log, payments, refunds, disputes), prompt assembly, confidence gate and the human hand-off.
- `llm.service.ts` — proxy to the model. The client never sees the key: the API adds `Authorization: Bearer <CHATBOT_LLM_API_KEY>` and `X-Chatbot-API-Key: <CHATBOT_TUNNEL_KEY>`. It speaks the OpenAI API (`POST {base}/chat/completions`) or the Dify app API (`POST {base}/chat-messages`, selected by `CHATBOT_LLM_PROVIDER=dify` or an `app-...` key). Circuit breaker: 3 failures (timeout or 5xx) open the breaker for 60 s, then one test request (half-open). A health probe runs every 30 s.
- `pii.ts` — phone numbers, card numbers, OTP digits, GPS pairs and street-level addresses are removed before the text reaches the model or the index.

**Answer modes**

| Mode | When | What the user sees |
|------|------|--------------------|
| `hybrid_llm` / `sparse_llm` | Model key is set and the breaker is closed | Model answer grounded in the top chunks, with citations |
| `hybrid_extractive` | No model key yet | The matching policy text and citations, clearly labelled as text only |
| `degraded` | Model timeout, 5xx, breaker open | "The AI assistant is temporarily unavailable", and the question is put in the support queue |
| `clarify` | Confidence below `chatbot_confidence_threshold` (0.65) | Topic buttons instead of a generated answer (no hallucination) |

**Set your own API key** (no restart of the app is needed after a code change, only a restart for env changes):

```bash
# in backend/api/.env
CHATBOT_LLM_BASE_URL=https://api.openai.com/v1   # or your Colab tunnel URL
CHATBOT_LLM_API_KEY=sk-...
CHATBOT_LLM_MODEL=gpt-4o-mini
CHATBOT_TUNNEL_KEY=change-me                      # optional, sent as X-Chatbot-API-Key
CHATBOT_EMBEDDING_BASE_URL=https://api.openai.com/v1
CHATBOT_EMBEDDING_API_KEY=sk-...                  # same key is fine
CHATBOT_EMBEDDING_MODEL=text-embedding-3-small
```

Any OpenAI-compatible `/chat/completions` and `/embeddings` endpoint works. A Colab worker behind a tunnel must also answer `GET /health`. Without keys the assistant still answers from the policy corpus (extractive mode). Keep the keys in `backend/api/.env` or the server environment; never in the frontend files.

**Dify app**: use the API base URL with `/v1` and the app API key from Dify -> your app -> Access API. Do not use the public share link (`udify.app/chat/...`).

```bash
# in backend/api/.env
CHATBOT_LLM_PROVIDER=dify
CHATBOT_LLM_BASE_URL=https://api.dify.ai/v1
CHATBOT_LLM_API_KEY=app-...
```

Dify runs its own prompt, knowledge base and question classifier. The API sends the numbered local context, the chat history and the question as the `query` text, and reads `answer` from the reply.

**Admin console**

- **Assistant** page (`/admin/#/assistant`): model status, circuit breaker, tunnel configured, embedding status, retrieval and model latency, index size, feedback ratio and the human support queue.
- **Config** page: assistant limits (rate limits, confidence gate, top-k, timeouts). The tunnel URL can be changed at run time with `PATCH /api/v1/admin/configs` and `chatbot_llm_base_url`.

The assistant never cancels a trip, changes a fare or moves money. It explains and cites; a case that needs an action goes to the support queue.

## Deploy on Render (public server)

`render.yaml` at the repo root defines one free Render web service (`cargo-app`). It runs the API and serves `frontend/` from the same address, so the web apps and the APK work without this computer.

1. Put the code in a GitHub repo (branch `main`). Do not add `backend/api/.env`, `node_modules/`, or `mobile/.android-sdk/`; `.gitignore` already hides them.
2. In the Render dashboard: **New +** → **Blueprint** → connect the repo → **Apply**. When Render asks for `MONGODB_URL`, paste the full `mongodb+srv://...` value from `backend/api/.env`.
3. Wait for the build and deploy to finish. The service URL is `https://cargo-app-xxxx.onrender.com`. Check `https://cargo-app-xxxx.onrender.com/api/v1/health` → `{"status":"ok"}`.
4. In MongoDB Atlas: **Network Access** → allow access from anywhere (`0.0.0.0/0`), so Render can reach the database.
5. Open `https://cargo-app-xxxx.onrender.com/customer/`, `/driver/`, and `/admin/`.

Notes
- The free plan sleeps after 15 minutes with no traffic. The first request after sleep can take 30–60 seconds.
- `NODE_ENV` is set to `production` in `render.yaml`. The login code is sent by SMS through Twilio and is never returned by the API.
- Set these Render env vars: `MONGODB_URL`, `JWT_SECRET`, `ESTIMATE_SECRET`, `ADMIN_PHONE`, `ADMIN_NAME`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`. If Render did not update `NODE_ENV`, set it to `production` in the Render dashboard.
- The live database has no demo users or test bookings. `npm run purge-demo -w @cargo/api` removes old demo rows from the database.
- Without `render.yaml`: **New +** → **Web Service**, build command `npm install && npm run build`, start command `npm start`, health check path `/api/v1/health`, and set the same env vars.
- To point the APK at Render: `bash mobile/build-apk.sh https://cargo-app-xxxx.onrender.com`, then install the new `mobile/cargo.apk`. You can also type the Render URL on the app's first screen.

## Mobile app (Android APK)

`mobile/cargo.apk` is a small Android app (21 KB, Android 7.0+) that opens the Cargo web apps from a server address. See `mobile/README.md` for details.

- Install: copy `mobile/cargo.apk` to the phone, allow install from unknown sources, install and open **Cargo_Way_To_Home**. On first launch tap **Connect** to use the default server address.
- Default server address in the APK: `https://cargo-way-to-home.onrender.com` — the Render web service (see "Deploy on Render"). It works on mobile data and any Wi-Fi without this computer. The free plan sleeps after 15 minutes with no traffic; the first open can take 30–60 seconds.
- Local test server: `npm start` on `http://localhost:3000`. On the same Wi-Fi, you can type `http://<computer-IP>:3000` on the app's first screen. Change the address on the app's first screen or on the "Cannot reach the server" screen.
- Rebuild: `bash mobile/build-apk.sh [default-server-url]`. The sign key is `mobile/cargo.keystore` (password `cargo123`, kept out of git).
- The APK is a WebView wrapper. It does not bundle the web files; the app needs the server at the address above. Login codes come by SMS from the production server.

## What each app does

**Customer app** (`frontend/customer/`)
- **Sign in** (existing rider, phone + OTP) and **New customer** (name + phone + OTP) tabs. New accounts are saved in the database and sign in again with the same number.
- Book flow: pickup and drop-off on an interactive map (OpenStreetMap tiles). Type an address and pick from the list, tap a saved place, tap the map to drop the pickup or drop-off pin, or use **Use my location**. Customers never see latitude or longitude — only place names and map pins.
- Item category cards, compatible vehicle choice with price preview, fare sheet with breakdown, waiting policy and a 5-minute price hold timer. The price refreshes by itself when the hold expires. The vehicle and driver come from the customer's requirements (item category → allowed vehicle types, minimum capacity, then the nearest approved online driver with enough capacity and a good rating).
- Trip screen: searching state with timer, driver card (name, rating, plate, vehicle), **Live trip map** with pickup, drop-off and the assigned driver's live truck marker (shared only while the trip is active), 5-step timeline that moves by itself from the driver's location, cancel with refund preview, payment after completion (Razorpay UPI / Card / Wallet, or cash), **Rate your driver** card after completion, problem report form. Updates every 2.5 s.
- Trips list, account page (name, saved places with a map picker and address search, no lat/lng fields), sign out. The session stays signed in until you sign out.
- **Help** button (bottom right): the AI assistant, with citations, thumbs feedback and a human-agent hand-off.

**Driver app** (`frontend/driver/`)
- **Sign in** tab for approved drivers (phone + OTP) and **New driver** tab to send a sign-up request to the admin (name, phone, vehicle type, vehicle number, licence number, capacity).
- Approval screen: a new driver sees **Waiting for admin approval** and cannot go online. Rejected drivers see the reason and can change details and send the request again. The screen checks for approval every 5 seconds by itself.
- Home (approved drivers): go online / go offline, active trip card, and a **Map** card. While online, the map shows the driver's own position and pins for open customer pickup requests near them that fit the driver's vehicle type and capacity. Tap the map or use **Use my phone location** to move the driver pin (no lat/lng inputs). The map updates every 4 s and the driver location is sent every 5 s while online.
- Trip offers: offer sheet with fare, category, vehicle, pickup/drop-off and a 20-second auto-decline countdown; Accept or Decline; one active trip at a time.
- Trip screen: **Trip map** with driver, pickup and drop-off pins, automatic trip steps from the driver location (accepted → on the way → at pickup → moving → complete), live location sent every 3 s (from phone GPS when allowed, else the map pin), **Use my phone location** button, waiting charge shown on the fare card, cancel trip. No manual step buttons and no rider-rating card.
- Earnings: today, this week, all time totals and the completed trip list. Account page: name edit, sign out.
- **Help** button (bottom right): the AI assistant (waiting charges, cancellation shares, payout questions) with citations.

**Admin console** (`frontend/admin/`)
- Dashboard KPI cards (bookings, revenue captured, active drivers, cancel rate, match success, average rating, pending driver requests), booking outcome bars, people/fleet summary; auto-refresh every 5 minutes.
- Drivers: new requests sort to the top with licence number and vehicle; filter by verification status, approve, reject with a reason (ADMIN, OPS). Only approved drivers can go online and receive offers.
- Bookings: latest 200 bookings, status filter, ID search (ADMIN, SUPPORT).
- Disputes: queue with SLA chips; resolve with refund, warning or no action (ADMIN, SUPPORT).
- Refunds: manual review queue; approve full or partial, or reject (ADMIN).
- Rate Cards: current and past cards; create an effective-dated card (ADMIN).
- Config: grouped settings with a before/after diff before saving (ADMIN can edit, OPS can view), including the AI assistant limits.
- **Assistant**: model and tunnel status, circuit breaker, retrieval index size, latency, feedback ratio and the human support queue.
- **Help** button (bottom right): the AI assistant, the same widget as the other apps.

## Implemented rules (TRD references)

- **FR-02 estimate validity:** signed estimate token, 300 s TTL; expired token returns 409 `ESTIMATE_EXPIRED` with a fresh estimate in `error.details.fresh_estimate`.
- **FR-04 / FR-16 cancel and refund:** free cancel ≤ 300 s, or before driver accepts, or after accept before en route → `AUTO` full refund. After en route → `MANUAL` review with 48 h SLA; a sweep job converts overdue reviews to `AUTO_SLA_PARTIAL` of 50% of base fare. Driver cancel before start → full refund.
- **FR-05 category → vehicle:** category allowed vehicle types plus minimum capacity; 422 codes `VEHICLE_TYPE_NOT_ALLOWED`, `VEHICLE_CAPACITY_TOO_LOW`, `CATEGORY_INACTIVE`.
- **Fare engine:** base + per-km × distance; distance uses haversine × 1.35 until Google Routes is wired; waiting charge after 5-minute grace at $0.50/min.
- **Booking state machine:** `REQUESTED → ACCEPTED → EN_ROUTE_TO_PICKUP → ARRIVED_PICKUP → IN_TRANSIT → COMPLETED`, plus `CANCELLED` and `EXPIRED`; server-computed `actions` in every booking response.
- **Dispatch:** nearest online, approved driver with matching vehicle type, enough capacity, no active booking, no pending offer, above the rating gate (4.0 after 10 ratings); 20 s offer TTL; one active booking per driver and one open request per rider.
- **Payments (Razorpay):** pay after completion through Razorpay Checkout (`POST /bookings/:id/pay/order`, then `POST /bookings/:id/pay/verify`). The server checks the signature and the payment amount. Cash is recorded with `POST /bookings/:id/pay`. Idempotent `Idempotency-Key`; invoice number returned.
- **Ratings:** the customer rates the driver once per trip; the API still accepts a driver rating for audit tests, but the driver app does not show a rating card. Driver average updates.
- **Disputes:** 48 h window from `completed_at`, one open dispute per trip, staff resolution with optional refund.
- **Admin:** overview KPIs, driver verification, effective-dated rate cards, config patch with validation, disputes, refund review, audit log.
- **Driver approval:** a new driver request starts as `SUBMITTED` and cannot go online or receive offers. Admin approval sets `APPROVED` and clears any old rejection reason; rejection stores the reason on the driver row and the driver sees it. Re-applying sets the status back to `SUBMITTED`.
- **Driver:** online/offline, nearby customer pickup requests (only for approved online drivers, filtered by vehicle type and capacity and within 15 km), offers, accept/reject, location ingest with 50 m accuracy filter, earnings. Live location appears in the booking response for the rider and assigned driver only while the trip is active.
- **Automatic trip steps:** `POST /drivers/location` also moves the active trip. The server checks the accepted location point against the pickup and drop-off points (geofence = `arrival_geofence_meters`, default 150 m; leave radius = 1.5 × that): accepted → `EN_ROUTE_TO_PICKUP` → `ARRIVED_PICKUP` → `IN_TRANSIT` → `COMPLETED`. Events are written with actor `SYSTEM`. The manual `en-route`, `arrive`, `start`, `complete` endpoints stay for tests and fallback. Noisy points (> 50 m accuracy) are not stored and do not move the trip.
- **Auth checks:** `otp/request` and `otp/verify` accept `purpose` (`customer_signin`, `customer_signup`, `driver_signin`, `driver_signup`). The server checks the account before it sends a code: unknown customer → 404 `ACCOUNT_NOT_FOUND`; existing customer sign-up → 409 `ACCOUNT_EXISTS`; unknown driver → 404 `DRIVER_NOT_FOUND`; existing driver sign-up → 409 `DRIVER_ALREADY_REGISTERED`. Requests without `purpose` keep the old behaviour for staff login and smoke tests.

## API surface

Routes use the `/api/v1` prefix (full contracts in TRD §5.2–5.5):

- `auth`: `POST /auth/otp/request`, `/auth/otp/verify`, `/auth/customer/register`, `/auth/driver/register`, `/auth/refresh`, `/auth/logout`
- `me`: `GET/PATCH /me`, `GET/POST/DELETE /me/locations`
- `categories`: `GET /categories`, `GET /categories/:id/fares`
- `fares`: `POST /fares/estimate`
- `bookings`: `POST/GET /bookings`, `GET /bookings/:id`, `POST /bookings/:id/cancel`, `/pay`, `/pay/order`, `/pay/verify`, `/rating`, `/disputes`, `/en-route`, `/arrive`, `/start`, `/complete`
- `drivers`: `GET /drivers/me`, `GET /drivers/nearby`, `POST /drivers/reapply`, `POST /drivers/online`, `/offline`, `/location`; `GET /drivers/offers`, `/earnings`
- `offers`: `POST /offers/:id/accept`, `/reject`
- `disputes`: `GET /disputes`, `GET /disputes/:id`
- `admin`: `analytics/overview`, `bookings`, `drivers`, `drivers/:id/verify`, `rate-cards` (GET/POST), `configs` (GET/PATCH), `disputes`, `disputes/:id/resolve`, `refunds`, `refunds/:id/review`, `chatbot/health`, `chatbot/tickets`
- `chatbot`: `POST /chatbot/query` (session id optional, returns `messageId`, `response`, `citations`, `mode`, `confidence`)
- `chat`: `POST /chat/sessions`, `GET /chat/sessions`, `GET /chat/sessions/:id/messages`, `POST /chat/feedback` (1 or -1), `POST /chat/escalate` (human agent)

Errors use the envelope from TRD 5.1: `error.code`, `error.message`, `error.details`, `error.request_id`.

## Environment variables (backend)

The API reads `backend/api/.env` when it exists. Keys: `MONGODB_URL` (needed; example in `backend/api/.env.example`), `CHATBOT_LLM_PROVIDER` (`openai` or `dify`), `CHATBOT_LLM_BASE_URL`, `CHATBOT_LLM_API_KEY`, `CHATBOT_LLM_MODEL`, `CHATBOT_TUNNEL_KEY`, `CHATBOT_EMBEDDING_BASE_URL`, `CHATBOT_EMBEDDING_API_KEY`, `CHATBOT_EMBEDDING_MODEL`, `MONGODB_DB` (optional database name override), `MONGODB_DNS_SERVERS` (optional DNS servers for `mongodb+srv` lookup; see below), `PORT` (3000), `JWT_SECRET`, `ESTIMATE_SECRET`, `SEED_ON_START` (`true`), `SCHEDULER_ENABLED` (`true`), `ADMIN_PHONE`, `ADMIN_NAME`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `NODE_ENV` (when `production`, the OTP is sent by SMS and `dev_code` is not returned; locally it is logged and returned).

On networks where Node's built-in DNS lookup cannot resolve the cluster (for example when the local resolver is a loopback stub), the API falls back to `8.8.8.8` and `1.1.1.1` for `mongodb+srv` URLs. Set `MONGODB_DNS_SERVERS` to use other DNS servers. The cluster user needs `readWriteAnyDatabase` role; `dropDatabase` is not needed because the reset command deletes documents, not databases.

## External services

| Need | Live behaviour | Local behaviour |
|------|---------------|-----------------|
| OTP / SMS | Twilio SMS (`TWILIO_*` env vars); no code is returned | code is logged and returned as `dev_code` |
| Payments | Razorpay Checkout (`RAZORPAY_*` env vars) and cash | Razorpay keys can also be used locally; tests use the direct `pay` path |
| Maps / distance | Frontend: Leaflet map with free OpenStreetMap tiles; address search and reverse geocoding use the public OpenStreetMap Nominatim service (no API key). Backend: haversine × 1.35 for fare distance. | Frontend map: `frontend/shared/map.js` (swap tiles or replace with Google Maps JS + Places when a key is ready). Backend distance: `backend/api/src/fare/fare.service.ts` (Google Routes). |
| Push notifications | not sent | add FCM after the booking/offer events exist |
| Email invoices | invoice number only, no PDF or email | `payment.service.ts` + AWS SES |

Keep keys in environment variables or a local `.env` file (already ignored by git). Never put keys in frontend files.

## Deliberate deviations

1. **Storage:** MongoDB Atlas (database `cargo`) instead of PostgreSQL 16 + PostGIS + Prisma. `DatabaseService` (`backend/api/src/db/database.service.ts`) holds one shared MongoDB client and the database handle; the services use the official `mongodb` driver directly. Every SQL table from TRD 4.5 is a collection with the same field names (money in integer cents, ISO-8601 text timestamps, `lat`/`lng` numbers); each document uses its `id` value as `_id`. Indexes replace the SQL constraints and live in `backend/api/src/db/schema.ts`: unique phone, driver per user, licence, vehicle number, one active booking per driver, one open request per rider, one pending offer per driver, one rating per rater per booking, one payment per idempotency key. Multi-row writes that used SQL transactions now run as a few ordered writes; the unique indexes stop a double booking or double payment. Seed data is written with upserts, so restart never overwrites user changes.
2. **Frontend stack:** the customer, driver and admin apps are plain HTML/CSS/JavaScript single-page apps with hash routes, not React Native mobile apps or React 18 + Vite + Tailwind + Radix. This keeps every app runnable in the browser with zero extra packages. They use the TRD 13.2 design tokens, touch-sized controls (48 px), labelled inputs, keyboard focus rings and confirmation dialogs.
3. **Updates:** no WebSocket gateway yet. Open trip screens poll REST every 2.5 s, the driver app polls offers every 2.5 s and nearby requests every 4 s, and sends its location every 3 s on a trip (every 5 s while online on the home map). WebSocket contracts are fixed in TRD 5.5 and can replace the polling later.
4. **Maps:** Leaflet + OpenStreetMap tiles + Nominatim search run with no API key, so maps work out of the box. If Leaflet or the internet is not available, a simple offline fallback map still lets users set points. Customers and drivers never enter latitude/longitude numbers. The backend still uses haversine × 1.35 for fare distance until Google Routes is wired with a key.
5. **Admin console sign-in:** staff phone + OTP from the existing API, not email + password + TOTP MFA. Driver KYC document previews are not shown because upload is not built.
6. **Chatbot storage and runtime:** the chatbot TRD asks for PostgreSQL 16 with pgvector + tsvector, Redis and SQS. This deployment keeps the existing MongoDB database, so `rag_chunks`, `chat_sessions`, `chat_messages` and `ai_feedback` are collections with the same fields; dense cosine similarity and BM25 ranking run in the API process (the corpus is small), the 60-second hot-chunk cache and the sliding-window rate limiter are in memory, and an unanswerable question is written to the `chat_support_tickets` collection instead of an SQS queue. The session/message/feedback API contracts, tenant scoping, PII redaction, circuit breaker and fallbacks follow the TRD.
7. **Not built yet:** trip share links (FR-18), SOS / emergency contacts (FR-19), fare split (FR-09/FR-14), PDF invoices by email, push notifications, driver KYC document upload, daily-series charts in the admin dashboard, production Postgres/PostGIS adapter, a cross-encoder reranker, and the weekly Recall@5 / MRR evaluation job.

## Verification done

- AI hybrid RAG chatbot (this change):
  - `npm run build` passes (validation then API).
  - Policy, session, feedback and health checks against a test database (`MONGODB_DB=cargo_chatbot_test`, port 3100, no model key): 27 of 27 passed. A real booking was created, then a waiting-charge question cited FR-08, a booking question cited the booking record, `VEHICLE_TYPE_NOT_ALLOWED` was found by exact lookup, a vague question returned topic buttons, a second rider could not see the first rider's booking or session, feedback and escalation worked, the admin health page returned the index and queue, a rider got 403 on it, and the 11th question in a minute returned `RATE_LIMITED`.
  - Model path against a local OpenAI-compatible stub (port 3102): the model answer used the retrieved context, the `X-Chatbot-API-Key` and bearer headers arrived, `[1]` became a citation, and the query used the dense layer with stored embeddings (7 of 7 checks).
  - Degradation: after the stub was stopped, answers switched to the static unavailable message with a support ticket, and the breaker went to OPEN (3 of 3 checks).
  - Not checked: the widget's look and touch flow in a browser (only that `/shared/chatbot.js`, `/shared/chatbot.css` and the three app pages return 200 and reference the widget), a real OpenAI or Colab endpoint, real embedding quality (the local stub used hashed bag-of-words vectors), and the Recall@5 / MRR quality targets.

- Android APK (this change):
  - Built `mobile/cargo.apk` with the Android SDK build-tools 35 (no Gradle): aapt2, javac, d8, zipalign, apksigner. `apksigner verify` passes (APK Signature Scheme v2 and v3), `zipalign -c 4` passes.
  - `aapt2 dump badging` shows package `com.cargo.app`, version 1.0, label `Cargo_Way_To_Home`, min SDK 24, target SDK 34, launchable activity `com.cargo.app.MainActivity`, permissions INTERNET / ACCESS_NETWORK_STATE / ACCESS_FINE_LOCATION / ACCESS_COARSE_LOCATION.
  - The Cloudflare quick tunnel returned 200 for `/api/v1/health` and `/` through the public HTTPS address.
  - Not checked: install and use on a real Android phone (no phone or emulator connected; `adb devices` listed none). The WebView, geolocation prompt, back button and server address screens were compiled but not run on a device.
- MongoDB migration: all storage moved from local SQLite to the MongoDB Atlas cluster in `backend/api/.env`.
  - `npm run build` passes. `npm test` passes: 52 tests against the MongoDB test databases (same list as before: fare fixtures A–D, category/vehicle rules, estimate token expiry, booking state machine, dispatch, waiting charge, cancel/refund rules and 48 h SLA sweep, request expiry, payment idempotency, two-way ratings, disputes, admin rate cards/config/verification, customer and driver sign-up then sign-in with the same number, automatic trip steps from location pings).
  - `npm run seed` added 4 categories and 6 drivers to the `cargo` database; all seed steps use upserts.
  - `npm run smoke` passed against the `cargo` database on port 3000: OTP login → categories → estimate → FR-05 rejection → booking → driver offer/accept → full trip → payment → rating → admin overview, rate cards and configs. After that, `npm run reset -w @cargo/api` cleared the test trip data and reloaded the seed (9 users, 6 drivers, 4 categories, 0 bookings).
  - Server started on port 3000: `/api/v1/health`, `/`, `/customer/`, `/driver/`, `/admin/` all return 200.
  - Old SQLite file `backend/api/data/cargo.db` is removed; the code no longer uses `node:sqlite`.
  - Not checked after the migration: the browser click-through flows. The API contract and static pages are unchanged; only the storage layer behind the API changed.
- Earlier checks (SQLite build, before this migration):
  - `npm test` passed 52 tests. `npm run smoke` passed against a fresh database on port 3100: OTP login → estimate → FR-05 rejection → booking → driver offer/accept → full trip → payment → rating → admin overview, rate cards and configs.
- Full browser check in headless Chrome (two tabs, mobile size 390×844 for customer and driver, 1440×1000 for admin) against the running server on port 3000:
  - Customer: login, route step, category cards, vehicle cards with previews, fare sheet ($10.09, price held 5:00, base + distance lines), confirm booking, searching state, assigned driver card with plate DL-01 and timeline, completed view with pay button, mock payment (invoice `INV-20261224-…`), 5-star rating with comment, problem report form and confirmation, trips list, account page with saved places.
  - Driver: login, home offline → go online, offer sheet with fare and countdown, accept, all four trip steps, rate rider, earnings page with today/this week/all-time totals and the completed trip row, back to home.
  - Admin: login, dashboard shows the new bookings and revenue, disputes page shows the report opened in the customer app, bookings table populated.
  - Launcher page shows the three app cards. No JavaScript errors in any app.
- Driver approval, maps and live location checks:
  - API check: new driver sign-up → `SUBMITTED` → cannot go online → admin sees request (`pending_drivers`, pending list with licence) → reject with reason → driver sees reason and cannot go online → re-apply → approve → driver goes online → nearby list shows the rider's pickup → rider sees the driver's live location and its movement (22 of 23 checks passed; the one leftover assertion expected no location right after accept, but the location is already there from the driver's last ping, which is correct).
  - Headless Chrome end-to-end (three tabs: rider, driver, admin; mobile width 430): rider login → map route step with no latitude/longitude inputs → address search → saved place → map click sets drop-off → fare → driver sign-up → waiting-for-approval screen → admin sees request and approves → driver screen switches to the dashboard → driver goes online → rider books → driver map shows the customer pickup pin → offer sheet → accept → rider sees **Live trip map** with the driver marker → trip steps → complete. Result: 23 of 23 checks passed, no JavaScript errors in any app. Screenshots were reviewed.
- Also fixed during this check: the route step and driver screens hide latitude/longitude completely, map pins are not covered by hint badges, and form rows align correctly.
- Customer/driver auth, automatic tracking and rating checks:
  - API flow check (21 of 22; the one failure was a wrong key in the temporary script, categories load): unknown customer refused, new customer sign-up, same number signs in again, 10-digit number matches the `+91` account, duplicate sign-up refused, unknown driver refused, new driver request `SUBMITTED`, same number signs in, driver sees the approval screen; booking → offer → accept → location pings move the trip `EN_ROUTE_TO_PICKUP` → `ARRIVED_PICKUP` → `IN_TRANSIT` → `COMPLETED`; rider sees the driver location while active.
  - Headless Chrome login check (16 of 16): customer sign-up and sign-in tabs, duplicate/unknown-number messages, new customer signs up then signs in twice with the same number, driver signs in and lands on the dashboard, no rate-rider card on the driver dashboard, no JavaScript errors.
  - Headless Chrome trip check with simulated phone location (21 of 21): driver trip page has no manual step buttons, trip moves by itself as the simulated location reaches the pickup, leaves the pickup and reaches the drop-off; customer sees the live map, driver marker, automatic status, no latitude/longitude text; driver completed screen has no rating card; customer sees **Rate your driver**; no JavaScript errors.
  - The map `invalidate()` timer now catches a closed map, and the Leaflet zoom/fade animations are off, so closing a screen quickly does not log `_leaflet_pos` errors.

Not checked: real phone browsers and GPS permission prompts, screen-reader output, heavy traffic with many drivers, and the flows that depend on services not built yet (push, email, real payments). Nominatim public search has usage limits; use a paid or self-hosted provider for production.
