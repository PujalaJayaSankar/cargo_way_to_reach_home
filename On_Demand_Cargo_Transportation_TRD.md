# On-Demand Cargo Transportation Platform | Technical Requirements Document (TRD)

**Version:** 1.2  
**Status:** 🟢 Ready for implementation (see Section 15)  
**Document type:** Technical Requirements Document (TRD)  
**Derived from:** `On_Demand_Cargo_Transportation_PRD.md` v1.1  
**Last updated:** 2026-12-23  
**Audience:** Backend, mobile, web, QA, DevOps, Security, Design

**Revision history**

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | 2026-12-23 | Initial TRD from PRD v1.1 |
| 1.1 | 2026-12-23 | Added UI/UX design (Section 13), frontend architecture & design system (Section 14), implementation readiness assessment (Section 15) |
| 1.2 | 2026-12-23 | Closed clarification gates with edge cases (1.4); added schema DDL (4.5), OpenAPI + WebSocket contracts (5.4–5.5), security/threat/SLO matrix (7.8), wireframes + component inventory + design gates (13.10–13.12), frontend contracts (14.9–14.12); readiness score 8.7 → 9.2 |

---

## 1. Purpose & Scope

### 1.1 Purpose
This TRD translates the PRD into an implementable technical design. It defines system architecture, components, data model, APIs, real-time flows, integrations, non-functional implementation and delivery mapping for the MVP (Phase 1, Weeks 1–12).

### 1.2 In Scope (MVP)
- Rider mobile app (booking, fare estimate, live tracking, payment, history, ratings, trip sharing, disputes)
- Driver mobile app (online/offline, trip accept/reject, navigation, earnings, verification upload)
- Admin web console (KYC/vehicle verification, rate management, dispute resolution, analytics, config)
- Backend services: auth, booking, dispatch, fare engine, payments, notifications, tracking
- Integrations: maps/distance, payment gateway, SMS, push notifications, email

### 1.3 Out of Scope (Phase 2)
Scheduled/advance booking, multi-stop route optimization, corporate/gift cards, driver incentives, multi-city, fleet dashboard, advanced analytics, surge pricing automation (design hooks only), geofencing zones.

### 1.4 Assumptions & Clarification Gates
The 3 PRD Sprint 0 clarification gates are **resolved** in this TRD. They are fixed as testable rules with edge cases. PRD v1.2 must copy these rules so product and engineering read the same text. Every number in these rules is a config key (Section 16.A), so a change is a config change, not a code change.

| Gate | Resolved Rule | Edge Cases (all tested) | Technical Impact |
|------|---------------|-------------------------|-------------------|
| **FR-02** Fare validity | Estimate is valid for **300 s** from issue **or** until driver accepts, whichever comes first | (a) At 300 s with no accept, token is invalid; `POST /bookings` returns 409 `ESTIMATE_EXPIRED` plus a fresh estimate in the same response. (b) Driver accept locks the fare; validity check stops. (c) Re-estimate fires once per trigger when ETA changes > 3 min or route distance deviates > 2 km; each change is an append-only `fare_adjustments` row with reason and is shown to the rider. (d) Waiting charge is a policy line in the estimate, not a predicted amount. (e) A fare increase > 10% vs estimate blocks capture and flags the payment for review | Signed estimate token + Redis TTL; `fare_estimates` audit row; route snapshot on booking; deviation check in the tracking loop |
| **FR-04** Cancel & refund | Free cancel **≤ 300 s** from `requested_at`; full refund if the driver has not accepted; full refund after accept if cancelled before `en_route_at`. After `en_route_at`: manual review; if not processed within 48 h → auto refund of 50% of base fare | (a) Clock uses server `requested_at`; exactly 300 s still qualifies. (b) Driver cancels → full refund, no rider penalty. (c) Booking `EXPIRED` (no driver in 15 min) → no charge. (d) Rider cancel after `IN_TRANSIT` is not self-serve; support only. (e) Reschedule in MVP = cancel + rebook (see design note) | `requested_at`, `accepted_at`, `en_route_at` drive the refund rule in Payment Service |
| **FR-05** Category → vehicle | Furniture → 3w or 4w; General → 3w or 4w; Appliance → 4w only; Bulk → 4w only. Also vehicle `capacity_kg` must be ≥ category `min_capacity_kg` (seed: General 0, Furniture 50, Appliance 100, Bulk 300 kg). Reject with 422 `VEHICLE_TYPE_NOT_ALLOWED` and list allowed types | (a) Wrong vehicle type → 422 with allowed list; client shows only allowed options. (b) Inactive category or vehicle type → 422 `CATEGORY_INACTIVE`. (c) Capacity below minimum → 422 `VEHICLE_CAPACITY_TOO_LOW`. (d) Admin disables a category → new estimates fail, existing bookings continue | Policy checked in Fare Engine **and** Booking Service; `categories.allowed_vehicle_types` + `min_capacity_kg` in DB; unit tests per category |

**Design note:** PRD FR-04 mentions "reschedule up to 2h before pickup". MVP supports on-demand booking only; the reschedule rule is implemented as cancel + rebook. A nullable `rescheduled_from_booking_id` column prepares for Phase 2 scheduled booking.

---

## 2. Architecture Overview

### 2.1 High-Level Architecture

```mermaid
flowchart TB
    subgraph Clients
        RA[Rider App<br/>React Native]
        DA[Driver App<br/>React Native]
        AW[Admin Console<br/>React Web]
    end

    subgraph Edge
        CDN[CDN / WAF]
        GW[API Gateway<br/>REST + WebSocket]
    end

    subgraph Backend Services
        AUTH[Auth & Identity Service]
        BOOK[Booking Service]
        FARE[Fare & Pricing Engine]
        DISP[Dispatch & Matching Service]
        TRACK[Tracking & ETA Service]
        PAY[Payment & Ledger Service]
        NOTIF[Notification Service]
        ADMIN[Admin & Config Service]
        DOCS[Document & KYC Service]
        DISPUTE[Dispute Service]
    end

    subgraph Data
        PG[(PostgreSQL 16 + PostGIS)]
        REDIS[(Redis 7<br/>cache, geo, pub/sub, queues)]
        S3[(S3<br/>docs, invoices, evidence)]
        MQ[[SQS / Event Bus]]
    end

    subgraph External
        MAPS[Google Maps<br/>Geocode, Directions, ETA]
        PGW[Payment Gateway<br/>Razorpay primary]
        SNS[AWS SNS<br/>SMS/OTP]
        FCM[FCM / APNs<br/>Push]
        SES[Amazon SES<br/>Email]
    end

    RA & DA & AW --> CDN --> GW
    GW --> AUTH & BOOK & TRACK & PAY & ADMIN & DISPUTE & DOCS
    BOOK --> FARE & DISP
    DISP --> REDIS
    TRACK --> REDIS & MAPS
    TRACK --> DA
    BOOK & FARE & DISP & PAY & DISPUTE --> PG
    BOOK & PAY & NOTIF & TRACK --> MQ
    PAY --> PGW
    AUTH & NOTIF --> SNS
    NOTIF --> FCM & SES
    DOCS & PAY --> S3
    FARE --> REDIS
```

### 2.2 Architectural Style
- **Modular monolith → service extraction.** One NestJS codebase with strict module boundaries, deployable as one container for MVP, with separate workers for async jobs and a dedicated WebSocket gateway. Bounded contexts match services above and can split later without API changes.
- **Stateless API instances** behind the load balancer. All session/rate/geo state lives in Redis.
- **Async by default for side effects** (notifications, invoices, analytics, GPS persistence) via SQS + outbox pattern (`outbox_events` table, publisher worker) to avoid lost events on DB commit.
- **Read/write split on PostgreSQL** for tracking-heavy reads (replica optional at pilot scale).

### 2.3 Technology Stack

| Layer | Choice | Reason |
|-------|--------|--------|
| Mobile apps (rider, driver) | React Native 0.76 + TypeScript, Hermes, React Navigation, TanStack Query, Zustand | One codebase, native maps/SDKs, fast cold start target |
| Admin console | React 18 + TypeScript + Vite, TanStack Table/Query | Same language, simple internal tool |
| Backend | Node.js 22 LTS + TypeScript, NestJS, Prisma ORM (raw SQL for PostGIS) | Type safety shared with clients, strong WS support |
| Realtime | WebSocket gateway (Socket.IO with Redis adapter), REST fallback polling | Tracking and trip state push |
| Database | PostgreSQL 16 + PostGIS, RDS Multi-AZ | Relational integrity + geo queries |
| Cache / Geo / PubSub | Redis 7 (ElastiCache) + Redis GEO | Driver location index, estimate cache, rate cache, locks |
| Queue / Events | AWS SQS + SNS topics | Managed, cost-effective |
| Object storage | AWS S3 (SSE-KMS, signed URLs) | KYC docs, invoices, dispute evidence |
| Maps | Google Maps Platform: Places, Geocoding, Routes/Distance Matrix, Maps SDK | Geocode, distance, ETA, navigation deep link |
| Payments | Razorpay (UPI, cards), wallet as internal ledger; gateway abstraction interface | PCI-DSS SAQ-A scope, India-first |
| SMS / Email / Push | AWS SNS / Amazon SES / FCM + APNs | PRD decision: AWS SNS |
| Observability | OpenTelemetry, CloudWatch + Grafana, Sentry, structured JSON logs (`pino`) | SLO alerting |
| Infrastructure | AWS ECS Fargate, ALB, RDS, ElastiCache, S3, KMS, Secrets Manager; Terraform IaC | Containerized blue/green |
| CI/CD | GitHub Actions → ECR → ECS blue/green (CodeDeploy) | Zero-downtime deploys |

---

## 3. Component Design

### 3.1 Auth & Identity Service
- **Auth flow:** phone number → 6-digit OTP via SNS (TTL 5 min, 5 attempts, resend cooldown 30 s, per-phone and per-IP rate limits) → on verify: create/find user → issue JWT pair.
- **Tokens:** access JWT (15 min, RS256) with `sub`, `role`, `scope`; refresh token (30 days, rotating, hashed in `refresh_tokens`, reuse detection revokes family).
- **Roles (RBAC):** `RIDER`, `DRIVER`, `ADMIN`, `SUPPORT`, `OPS`. Route guards by role + resource ownership (`rider_id == sub`, `driver.user_id == sub`).
- **Email verification:** link token (24 h) for riders when email is added.
- **Admin auth:** email + password (Argon2id) + TOTP MFA required.
- **Account states:** `active`, `suspended`, `pending_verification`. Drivers cannot go online until verification status is `approved`.

### 3.2 Fare & Pricing Engine
- **Formula (MVP):** `estimate = base_fare(category, vehicle_type) + per_km_rate(category, vehicle_type) × distance_km`
- **Rates:** PRD Section 7.3 values stored in `rate_cards` (versioned, `effective_from`), loaded from Redis cache (TTL 60 s) with pub/sub invalidation when admin updates. Propagation to apps ≤ 24 h requirement is met by 60 s cache + app fetch on launch.
- **Distance:** Google Routes API driving distance between pickup and drop-off; fallback = haversine × road factor 1.35 if Maps unavailable (flagged in estimate metadata).
- **Waiting charge:** `$0.50/min` after 5-minute grace at pickup (both configurable in `pricing_config`). Computed from `arrived_pickup_at` to `departed_pickup_at` (or driver "start trip" tap), minus grace. Shown in the pre-booking fare breakdown as rate + policy; actual minutes added at trip end.
- **Estimate token:** response returns `estimate_id`, `amount`, `currency`, `breakdown`, `distance_km`, `route_polyline_hash`, `expires_at` (now + 5 min), signed (HMAC) and cached in Redis with TTL 300 s. Booking confirmation must present a valid, unexpired token; expired token → 409 `ESTIMATE_EXPIRED` with fresh estimate.
- **Re-estimation triggers:** during trip, when (a) ETA changes > 3 min vs. estimate ETA, or (b) actual route distance deviates > 2 km from estimate distance. The new fare is recorded as `fare_adjustments` with reason and shown to rider; it supersedes the estimate per FR-06 only under these documented triggers.
- **Validation:** category minimum vehicle type (FR-05) enforced before estimate; unknown category or inactive rate card → 422.
- **Idempotency:** estimate and booking endpoints accept `Idempotency-Key`.
- **Example check (PRD test data):** Furniture 5 km on 3w = 3.00 + 1.50×5 = **$10.50**; Appliance 8 km 4w = **$21.00**; Bulk 3 km 4w = **$15.50**; General 2 km 3w = **$4.50**. These are seeded as unit-test fixtures.

### 3.3 Booking Service
- Owns booking lifecycle and the state machine.

```mermaid
stateDiagram-v2
    [*] --> REQUESTED: Rider confirms (valid estimate + idempotency key)
    REQUESTED --> ACCEPTED: Driver accepts (offer TTL)
    REQUESTED --> EXPIRED: No match within 15 min
    REQUESTED --> CANCELLED: Rider cancels
    ACCEPTED --> EN_ROUTE_TO_PICKUP: Driver starts navigation
    ACCEPTED --> CANCELLED: Rider cancels (before en route → full refund)
    EN_ROUTE_TO_PICKUP --> ARRIVED_PICKUP: Geofence enter (150 m) or driver tap
    EN_ROUTE_TO_PICKUP --> CANCELLED: Rider/driver cancel (fee rules apply)
    ARRIVED_PICKUP --> IN_TRANSIT: Item loaded + driver starts trip
    IN_TRANSIT --> COMPLETED: Driver ends trip at drop-off
    COMPLETED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

- **Status mapping:** PRD `en_route` is split into `EN_ROUTE_TO_PICKUP` and `IN_TRANSIT` (external API returns both plus an aggregate `en_route` flag for PRD compatibility).
- **Concurrency:** state transitions use optimistic locking (`version` column) + DB check constraints; invalid transitions → 409 `INVALID_STATE_TRANSITION`.
- **Booking creation:** transactional write of `bookings` + `booking_events` + outbox event `booking.requested` → Dispatch consumes.
- **Cancellation:** endpoint computes refund per FR-04/FR-16 policy in Payment Service; reason codes are enumerated.
- **Trip evidence:** every transition appends to `booking_events` (append-only audit log).

### 3.4 Dispatch & Matching Service
- **Availability index:** driver app sends heartbeat every 15 s while online (also refreshes `drivers.last_seen`); `GEOADD driver:online:<vehicle_type>` in Redis. Auto-offline job marks drivers offline after 5 min without heartbeat or no accepted trips in 5 min (configurable per PRD Open Decision).
- **Matching algorithm:**
  1. On `booking.requested`, query `GEOSEARCH` for online, verified, non-suspended drivers of the allowed vehicle type(s), capacity ≥ category minimum, ordered by (distance to pickup, rating desc).
  2. Offer to top driver via WebSocket/push with TTL 20 s (configurable); on reject/timeout, offer to next. Max 5 offers per wave, up to 15-min match SLA (`BOOKING_MATCH_TIMEOUT=900s`).
  3. Driver accept is atomic: Redis `SETNX lock:driver:<id>` + DB unique partial index `one_active_booking_per_driver`, then transition to `ACCEPTED`.
  4. Cancel remaining offers; on expiry with no accept → `EXPIRED` (no charge).
- **Driver rating gate:** drivers with `rating < 4.0` (min 10 ratings) are auto-suspended from dispatch and queued for Ops review (PRD threshold 4.0).
- **Metrics:** match success rate (KPI ≥ 85%), time-to-match histogram, offer acceptance rate.

### 3.5 Tracking & ETA Service
- **Ingest:** driver app POSTs `{lat, lng, bearing, speed, accuracy, ts}` every 15–30 s (target 15 s when EN_ROUTE, 30 s when IN_TRANSIT; adaptive if stationary to save battery). Batch endpoint accepts up to 10 points if offline.
- **Hot state:** latest point in Redis (`driver:loc:<driver_id>` + GEO index); live trip channel `trip:<booking_id>` publishes JSON point.
- **Delivery:** rider WebSocket subscribes to `trip:<booking_id>` (JWT + booking ownership check); message shape `{type:"location", booking_id, lat, lng, eta_seconds, distance_remaining_m, updated_at}`. ETA recalculated every 30 s via Google Routes (cached per route cell).
- **ETA updates:** push notification milestones: driver assigned, driver arrived, driver en route to drop, completed (FR-03, FR-23 configurable windows).
- **Persistence:** points buffered and batch-written to `trip_locations` (partitioned by month) — used for dispute evidence and fare deviation checks.
- **Geofence arrival:** PostGIS `ST_DWithin` on arrival radius 150 m with 30 s dwell → `ARRIVED_PICKUP`.
- **Deviation check:** compare travelled distance / polyline to snapshot; trigger re-estimate per FR-02 and log `fare_adjustments`.
- **Public trip share (FR-18):** `trip_shares` with random 32-byte token, hashed in DB, read-only SSE/WS endpoint, contact count max 2, expires at trip end + 30 min. Link shows status, live map, ETA — no PII beyond first name and vehicle number.

### 3.6 Payment & Ledger Service
- **Abstract `PaymentGateway` interface** with Razorpay adapter (MVP); webhooks verified with HMAC signature, idempotent processing via `webhook_events` unique key.
- **No card data stored** (PCI-DSS SAQ-A): UPI intent/collect, card tokenization via gateway, wallet = internal ledger (`wallet_accounts`, `ledger_entries`, double-entry; no cash default).
- **Charge timing:** authorization at booking confirmation (hold for estimated fare) or post-trip capture; reconciliation job for expired estimates. Overcapture beyond estimate allowed only when `fare_adjustments` exist; amount > estimate + 10% blocks capture pending dispute check.
- **Fare split (FR-09/FR-14):** `booking_participants` rows (`rider_id`, `share_amount`, `payment_status`); shares sum to final fare (rounding handled on owner share). Each participant pays via their own method; single consolidated invoice. Booking completes when all shares paid or within 48 h collection retry window; unpaid share → liability against participant, owner not blocked from closing trip.
- **Waiting charge:** computed in Booking Service at `IN_TRANSIT` transition and included in final fare.
- **Invoice (FR-15):** generated on `trip.completed` (PDF to S3, SES email, in-app list) with GST-compatible fields, fare breakdown, split shares.
- **Refunds (FR-16):**
  - Auto full refund: cancel ≤ 5 min from `requested_at`, or driver not accepted, or accepted & cancelled before `en_route_at`.
  - Later cancellation: manual review queue; SLA 48 h; if not processed by `trip_completed_at/cancelled_at` + 48 h → scheduled job auto-issues 50% of base fare as partial refund.
- **Webhook/cron:** `payment.reconciler` every 5 min for pending authorizations; `refund.sla_worker` every 15 min.

### 3.7 Notification Service
- Consumes domain events → templates (versioned) → channel routing:
  - Push: FCM/APNs (booking offers 20 s TTL, status changes, arrival).
  - SMS (SNS): OTP, refund issued, trip share link, emergency alerts.
  - Email (SES): invoice, dispute updates.
- `notification_log` with status, provider message id, retry (3 attempts, exponential backoff) and DLQ.
- User preferences table (transactional vs marketing); quiet hours not needed for transactional.
- Emergency (FR-19): one-tap sends location + trip link SMS/push to emergency contacts and marks `safety_events` record; optional deep link to device dialer for local emergency number.

### 3.8 Admin & Config Service
- **Verification (FR-17):** queue for driver KYC — license number, RC, insurance, permit, vehicle inspection photos; OCR assist optional; statuses `submitted → in_review → approved/rejected(reason)`; documents in S3 with signed URL (5 min TTL); audit trail in `admin_audit_logs`.
- **Rate management (FR-21):** CRUD rate cards & pricing config, versioned, effective-dated; four-eyes approval optional; changes audited; app propagation ≤ 24 h (actual ≤ 60 s).
- **Vehicle categories (FR-22):** 3-wheeler tempo (capacity 500 kg), 4-wheeler pickup (1,200 kg), min category mapping.
- **Config (FR-23):** key-value `configs` table: cancel window (5), grace period (5 min), waiting rate (0.50), inactivity threshold (5 min), offer TTL (20 s), match SLA (15 min), ETA notification windows, max emergency contacts (2).
- **Analytics dashboard:** read model/views over bookings/payments; metrics: bookings, revenue, active drivers, cancellation rate, match success, avg rating, payment success; refreshed every 5 min (materialized views).

### 3.9 Dispute Service (FR-20)
- Rider or driver opens a dispute within **48 h from `completed_at`** (server-side check on timestamp, not date boundary); one active dispute per booking.
- Evidence bundle auto-attached: booking events, GPS log summary, fare breakdown/adjustments, chat-free notes, uploaded photos (max 5, 5 MB each, S3).
- Workflow: `open → under_review → resolved(adjustment|refund|no_action|warning)`; admin decision can create refund/credit through Payment Service; both parties notified; TAT 48 h tracked, overdue alert to Ops.

### 3.10 Document & KYC Service
- Presigned S3 upload/download; MIME allowlist (jpg/png/pdf), size ≤ 5 MB; virus scan hook (ClamAV Lambda); metadata in `driver_documents`; retention policy 3 years post driver offboarding.

---

## 4. Data Model

### 4.1 Entity Relationship

```mermaid
erDiagram
    users ||--o{ bookings : places
    users ||--o{ locations : saves
    users ||--o| drivers : "is driver"
    drivers ||--|| vehicles : operates
    drivers ||--o{ bookings : fulfills
    vehicles ||--o{ bookings : assigned
    categories ||--o{ bookings : classifies
    rate_cards ||--o{ categories : prices
    bookings ||--o{ booking_events : logs
    bookings ||--o{ trip_locations : tracks
    bookings ||--o{ payments : paid_by
    bookings ||--o{ booking_participants : split
    bookings ||--o{ ratings : rated_by
    bookings ||--o{ disputes : disputed
    bookings ||--o{ fare_adjustments : adjusted
    bookings ||--o{ trip_shares : shared
    bookings ||--o| invoices : invoiced
    users ||--o{ emergency_contacts : has
    drivers ||--o{ driver_documents : uploads
    users ||--o{ admin_audit_logs : acts
```

### 4.2 Core Tables (PostgreSQL 16 + PostGIS)

| Table | Key Columns | Notes |
|-------|-------------|-------|
| `users` | `id uuid PK`, `phone varchar(20) UNIQUE NOT NULL`, `email varchar(255) UNIQUE`, `phone_verified_at`, `email_verified_at`, `full_name`, `password_hash`, `role user_role`, `is_active bool`, `created_at`, `updated_at` | OTP verification required; email optional until invoice |
| `refresh_tokens` | `id`, `user_id FK`, `token_hash`, `family_id`, `expires_at`, `revoked_at`, `replaced_by` | Rotation + reuse detection |
| `drivers` | `id uuid PK`, `user_id FK UNIQUE`, `license_number UNIQUE`, `license_expiry`, `verification_status`, `rating numeric(3,2) DEFAULT 5.00`, `rating_count int`, `is_online bool`, `last_seen timestamptz`, `last_location geography(Point,4326)`, `created_at` | One user ↔ one driver; `last_location` updated async (Redis is hot source) |
| `vehicles` | `id`, `driver_id FK UNIQUE`, `vehicle_number UNIQUE`, `vehicle_type` (3w/4w), `capacity_kg`, `fuel_type`, `status` (available/in_service/maintenance), `inspection_expires_at` | Capacity check on dispatch |
| `categories` | `id`, `name` UNIQUE (furniture/appliance/bulk/general), `description`, `allowed_vehicle_types enum[]`, `min_capacity_kg`, `is_active` | Appliance/Bulk → `{4w}`; Furniture/General → `{3w,4w}` |
| `rate_cards` | `id`, `category_id FK`, `vehicle_type`, `base_fare numeric(10,2)`, `per_km_rate numeric(10,2)`, `currency`, `effective_from`, `effective_to`, `is_active`, `created_by` | Versioned; one active per (category, vehicle_type) |
| `bookings` | `id uuid PK`, `rider_id FK`, `driver_id FK NULL`, `vehicle_id FK NULL`, `category_id FK`, `vehicle_type`, `pickup_location geography(Point,4326)`, `pickup_address text`, `drop_location geography(Point,4326)`, `drop_address text`, `distance_km numeric(6,2)`, `estimate_id`, `estimated_fare numeric(10,2)`, `final_fare numeric(10,2) NULL`, `waiting_charge numeric(10,2) DEFAULT 0`, `status booking_status`, `version int`, `requested_at`, `accepted_at`, `en_route_at`, `arrived_pickup_at`, `started_at`, `completed_at`, `cancelled_at`, `cancellation_reason`, `created_at`, `updated_at` | Partial unique index: one active booking per driver and per rider |
| `booking_events` | `id bigserial`, `booking_id`, `event_type`, `actor_type`, `actor_id`, `payload jsonb`, `created_at` | Append-only audit/evidence |
| `fare_adjustments` | `id`, `booking_id`, `previous_fare`, `new_fare`, `reason` (eta_change/route_deviation), `evidence jsonb`, `created_at` | FR-02 re-estimation |
| `fare_estimates` | `id uuid`, `rider_id`, `category_id`, `vehicle_type`, `pickup`, `drop`, `distance_km`, `eta_minutes`, `amount`, `breakdown jsonb`, `route_hash`, `expires_at`, `created_at` | Redis primary, DB audit copy |
| `trip_locations` | `booking_id`, `driver_id`, `location geography(Point,4326)`, `bearing`, `speed_kmh`, `recorded_at` | Partitioned by month; retention 90 days for evidence |
| `payments` | `id`, `booking_id`, `payer_user_id`, `amount`, `method` (upi/card/wallet), `gateway`, `gateway_ref`, `status` (pending/authorized/captured/failed/refunded/partially_refunded), `idempotency_key UNIQUE`, `created_at`, `updated_at` | No card numbers |
| `refunds` | `id`, `payment_id`, `booking_id`, `amount`, `reason`, `mode` (auto/manual/auto_sla_partial), `status`, `reviewed_by`, `sla_due_at`, `processed_at` | 48 h SLA worker |
| `ledger_entries` | `id`, `account_id`, `booking_id`, `direction`, `amount`, `entry_type`, `created_at` | Double-entry; driver payout ledger |
| `booking_participants` | `booking_id`, `user_id`, `role` (owner/co-rider), `share_amount`, `payment_status`, `invite_token` | Fare split |
| `ratings` | `id`, `booking_id`, `rater_user_id`, `ratee_user_id`, `rater_role` (rider/driver), `score 1..5`, `comment`, `created_at`, UNIQUE(booking_id, rater_user_id) | Two-way; updates driver rating aggregate |
| `disputes` | `id`, `booking_id`, `opened_by`, `category` (fare/quality/damage/other), `description`, `status`, `resolution`, `opened_at`, `resolved_at`, `sla_due_at` | 48 h window + SLA |
| `dispute_evidence` | `id`, `dispute_id`, `type`, `s3_key`, `text`, `created_by`, `created_at` | Photos + system logs |
| `trip_shares` | `id`, `booking_id`, `token_hash`, `contact_count`, `expires_at`, `revoked_at` | Max 2 contacts validated at creation |
| `emergency_contacts` | `id`, `user_id`, `name`, `phone`, `is_primary` | Max 2 active |
| `locations` | `id`, `user_id NULL`, `label` (home/store/landmark), `address_text`, `place_id`, `point geography(Point,4326)`, `is_favorite` | Saved addresses |
| `invoices` | `id`, `booking_id UNIQUE`, `invoice_number UNIQUE`, `amount`, `tax_breakdown jsonb`, `s3_key`, `emailed_at` | PDF |
| `driver_documents` | `id`, `driver_id`, `doc_type` (license/rc/insurance/permit/inspection), `s3_key`, `status`, `expiry_date`, `reviewed_by`, `reviewed_at` | KYC |
| `safety_events` | `id`, `user_id`, `booking_id`, `type` (sos/share), `location`, `created_at` | FR-19 audit |
| `configs` | `key PK`, `value jsonb`, `updated_by`, `updated_at` | Rate/window settings |
| `outbox_events` | `id`, `aggregate_type`, `aggregate_id`, `event_type`, `payload`, `published_at`, `created_at` | Transactional outbox |
| `webhook_events` | `id`, `gateway`, `event_id UNIQUE`, `payload`, `processed_at` | Idempotent webhooks |
| `admin_audit_logs` | `id`, `actor_id`, `action`, `entity`, `entity_id`, `before jsonb`, `after jsonb`, `created_at` | Compliance |

### 4.3 Indexes & Constraints
- `bookings(status) WHERE status IN ('REQUESTED','ACCEPTED','EN_ROUTE_TO_PICKUP','ARRIVED_PICKUP','IN_TRANSIT')`
- Unique partial: `(driver_id) WHERE status IN active`, `(rider_id) WHERE status = 'REQUESTED'` (one open request).
- GIST indexes on all `geography` columns; B-tree on `completed_at`, `requested_at` for reporting.
- Check: `estimated_fare >= 0`, `rating BETWEEN 1 AND 5`, `waiting_charge >= 0`.
- All timestamps `timestamptz` UTC; money `numeric(10,2)` with USD (configurable currency per deployment).

### 4.4 Redis Keyspaces
`seat` = short TTL.

| Key | Purpose | TTL |
|-----|---------|-----|
| `driver:online:{type}` (GEO) | Dispatch index | members expire via heartbeat cleanup |
| `driver:loc:{driver_id}` | Last point | 120 s |
| `estimate:{id}` | Estimate + signature data | 300 s |
| `rate_card:v{n}` | Active rates | 60 s + pub/sub invalidate |
| `lock:driver:{id}` / `lock:booking:{id}` | Accept/transition lock | 10 s |
| `otp:{phone}` | Hashed OTP, attempts | 300 s |
| `ratelimit:{scope}:{id}` | Sliding window | window |

### 4.5 Schema Contract (Core DDL)

The DDL below is the contract. The Prisma schema mirrors it; migrations use expand-contract only. `uuid` keys are UUIDv7 (time-ordered). All timestamps are `timestamptz`.

```sql
CREATE TYPE user_role      AS ENUM ('RIDER','DRIVER','ADMIN','SUPPORT','OPS');
CREATE TYPE vehicle_type   AS ENUM ('3w','4w');
CREATE TYPE vehicle_status AS ENUM ('AVAILABLE','IN_SERVICE','MAINTENANCE');
CREATE TYPE booking_status AS ENUM ('REQUESTED','ACCEPTED','EN_ROUTE_TO_PICKUP','ARRIVED_PICKUP','IN_TRANSIT','COMPLETED','CANCELLED','EXPIRED');
CREATE TYPE payment_status AS ENUM ('PENDING','AUTHORIZED','CAPTURED','FAILED','REFUNDED','PARTIALLY_REFUNDED');
CREATE TYPE refund_mode    AS ENUM ('AUTO','MANUAL','AUTO_SLA_PARTIAL');
CREATE TYPE verification_status AS ENUM ('SUBMITTED','IN_REVIEW','APPROVED','REJECTED','SUSPENDED');

CREATE TABLE users (
  id uuid PRIMARY KEY, phone varchar(20) NOT NULL UNIQUE, email varchar(255) UNIQUE,
  full_name varchar(120), password_hash text, role user_role NOT NULL DEFAULT 'RIDER',
  phone_verified_at timestamptz, email_verified_at timestamptz,
  is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE drivers (
  id uuid PRIMARY KEY, user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  license_number varchar(40) NOT NULL UNIQUE, license_expiry date,
  verification_status verification_status NOT NULL DEFAULT 'SUBMITTED',
  rating numeric(3,2) NOT NULL DEFAULT 5.00 CHECK (rating BETWEEN 1 AND 5), rating_count int NOT NULL DEFAULT 0,
  is_online boolean NOT NULL DEFAULT false, last_seen timestamptz,
  last_location geography(Point,4326), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX drivers_last_location_gix ON drivers USING GIST (last_location);

CREATE TABLE vehicles (
  id uuid PRIMARY KEY, driver_id uuid NOT NULL UNIQUE REFERENCES drivers(id),
  vehicle_number varchar(20) NOT NULL UNIQUE, vehicle_type vehicle_type NOT NULL,
  capacity_kg int NOT NULL CHECK (capacity_kg > 0), fuel_type varchar(20),
  status vehicle_status NOT NULL DEFAULT 'AVAILABLE', inspection_expires_at date
);

CREATE TABLE categories (
  id uuid PRIMARY KEY, name varchar(40) NOT NULL UNIQUE,
  description text, allowed_vehicle_types vehicle_type[] NOT NULL,
  min_capacity_kg int NOT NULL DEFAULT 0, is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE rate_cards (
  id uuid PRIMARY KEY, category_id uuid NOT NULL REFERENCES categories(id), vehicle_type vehicle_type NOT NULL,
  base_fare numeric(10,2) NOT NULL CHECK (base_fare >= 0), per_km_rate numeric(10,2) NOT NULL CHECK (per_km_rate >= 0),
  currency char(3) NOT NULL DEFAULT 'USD', effective_from timestamptz NOT NULL, effective_to timestamptz,
  is_active boolean NOT NULL DEFAULT true, created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX rate_cards_active_uix ON rate_cards (category_id, vehicle_type) WHERE is_active;

CREATE TABLE bookings (
  id uuid PRIMARY KEY, rider_id uuid NOT NULL REFERENCES users(id), driver_id uuid REFERENCES drivers(id),
  vehicle_id uuid REFERENCES vehicles(id), category_id uuid NOT NULL REFERENCES categories(id),
  vehicle_type vehicle_type NOT NULL, pickup_location geography(Point,4326) NOT NULL, pickup_address text NOT NULL,
  drop_location geography(Point,4326) NOT NULL, drop_address text NOT NULL,
  distance_km numeric(6,2) NOT NULL CHECK (distance_km > 0), estimate_id uuid,
  estimated_fare numeric(10,2) NOT NULL CHECK (estimated_fare >= 0), final_fare numeric(10,2),
  waiting_charge numeric(10,2) NOT NULL DEFAULT 0 CHECK (waiting_charge >= 0),
  status booking_status NOT NULL DEFAULT 'REQUESTED', version int NOT NULL DEFAULT 1,
  requested_at timestamptz NOT NULL DEFAULT now(), accepted_at timestamptz, en_route_at timestamptz,
  arrived_pickup_at timestamptz, started_at timestamptz, completed_at timestamptz, cancelled_at timestamptz,
  cancellation_reason varchar(40), match_deadline_at timestamptz NOT NULL,
  rescheduled_from_booking_id uuid REFERENCES bookings(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_active_booking_per_driver ON bookings (driver_id)
  WHERE driver_id IS NOT NULL AND status IN ('ACCEPTED','EN_ROUTE_TO_PICKUP','ARRIVED_PICKUP','IN_TRANSIT');
CREATE UNIQUE INDEX one_open_request_per_rider ON bookings (rider_id) WHERE status = 'REQUESTED';
CREATE INDEX bookings_active_ix ON bookings (status) WHERE status IN ('REQUESTED','ACCEPTED','EN_ROUTE_TO_PICKUP','ARRIVED_PICKUP','IN_TRANSIT');
CREATE INDEX bookings_pickup_gix ON bookings USING GIST (pickup_location);

CREATE TABLE booking_events (
  id bigserial PRIMARY KEY, booking_id uuid NOT NULL REFERENCES bookings(id),
  event_type varchar(48) NOT NULL, actor_type varchar(16), actor_id uuid, payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_events_booking_ix ON booking_events (booking_id, id);

CREATE TABLE fare_adjustments (
  id uuid PRIMARY KEY, booking_id uuid NOT NULL REFERENCES bookings(id),
  previous_fare numeric(10,2) NOT NULL, new_fare numeric(10,2) NOT NULL,
  reason varchar(24) NOT NULL, evidence jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payments (
  id uuid PRIMARY KEY, booking_id uuid NOT NULL REFERENCES bookings(id), payer_user_id uuid NOT NULL REFERENCES users(id),
  amount numeric(10,2) NOT NULL CHECK (amount > 0), method varchar(12) NOT NULL, gateway varchar(24) NOT NULL,
  gateway_ref varchar(120), status payment_status NOT NULL DEFAULT 'PENDING', idempotency_key varchar(80) NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_booking_ix ON payments (booking_id);

CREATE TABLE refunds (
  id uuid PRIMARY KEY, payment_id uuid NOT NULL REFERENCES payments(id), booking_id uuid NOT NULL REFERENCES bookings(id),
  amount numeric(10,2) NOT NULL CHECK (amount > 0), reason varchar(64) NOT NULL, mode refund_mode NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING', reviewed_by uuid REFERENCES users(id),
  sla_due_at timestamptz NOT NULL, processed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE booking_participants (
  booking_id uuid NOT NULL REFERENCES bookings(id), user_id uuid NOT NULL REFERENCES users(id), role varchar(12) NOT NULL,
  share_amount numeric(10,2) NOT NULL CHECK (share_amount >= 0), payment_status payment_status NOT NULL DEFAULT 'PENDING',
  invite_token_hash text, PRIMARY KEY (booking_id, user_id)
);

CREATE TABLE ratings (
  id uuid PRIMARY KEY, booking_id uuid NOT NULL REFERENCES bookings(id), rater_user_id uuid NOT NULL REFERENCES users(id),
  ratee_user_id uuid NOT NULL REFERENCES users(id), rater_role varchar(8) NOT NULL, score smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (booking_id, rater_user_id)
);

CREATE TABLE disputes (
  id uuid PRIMARY KEY, booking_id uuid NOT NULL REFERENCES bookings(id), opened_by uuid NOT NULL REFERENCES users(id),
  category varchar(16) NOT NULL, description text NOT NULL, status varchar(16) NOT NULL DEFAULT 'OPEN',
  resolution varchar(24), resolution_note text, opened_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz, sla_due_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX one_open_dispute_per_booking ON disputes (booking_id) WHERE status IN ('OPEN','UNDER_REVIEW');

CREATE TABLE trip_shares (
  id uuid PRIMARY KEY, booking_id uuid NOT NULL REFERENCES bookings(id), token_hash bytea NOT NULL UNIQUE,
  contact_count smallint NOT NULL CHECK (contact_count BETWEEN 0 AND 2), expires_at timestamptz NOT NULL, revoked_at timestamptz
);
```

The remaining tables (`refresh_tokens`, `fare_estimates`, `trip_locations` partitioned by month, `ledger_entries`, `invoices`, `dispute_evidence`, `emergency_contacts`, `locations`, `driver_documents`, `safety_events`, `configs`, `outbox_events`, `webhook_events`, `admin_audit_logs`, `notification_log`) follow the same style with the columns in Section 4.2. `trip_locations` has `PRIMARY KEY (booking_id, recorded_at)` and GIST on `location`, retained 90 days. Seed data from PRD Appendix D is inserted by `services/seed` (idempotent, dev/staging only).

---

## 5. API Design

### 5.1 Conventions
- Base path `/api/v1`; JSON; ISO-8601 UTC; money as string decimal (`"10.50"`) + `currency`.
- Auth: `Authorization: Bearer <jwt>`; idempotency key header on POST mutations (booking, cancel, payment).
- Pagination: cursor (`?cursor=&limit=`), default 20, max 100.
- Errors (RFC 7807-like):
```json
{
  "error": {
    "code": "VEHICLE_TYPE_NOT_ALLOWED",
    "message": "This item category needs a 4-wheeler. Select a pickup truck to continue.",
    "details": {"category": "appliance", "required_vehicle_types": ["4w"]},
    "request_id": "req_01J..."
  }
}
```
`message` follows FR usability rule: actionable, ≤ 2 sentences, no stack traces/jargon.
- Rate limits: OTP 5/10 min per phone; estimate 30/min/user; tracking ingest 100/min/driver; default 300/min/user.
- Versioning: additive changes only in v1; breaking → `/v2`.

### 5.2 Endpoint Summary

| Area | Method & Path | Auth | Notes |
|------|---------------|------|-------|
| Auth | `POST /auth/otp/request` | public | phone → send OTP |
| | `POST /auth/otp/verify` | public | returns token pair; creates user + selects role |
| | `POST /auth/refresh` | refresh token | rotation |
| | `POST /auth/logout` | user | revoke family |
| Profile | `GET/PATCH /me` | user | profile, role, addresses |
| | `POST /me/email/verify`, `POST /me/email/verify/confirm` | user | |
| Locations | `GET/POST/DELETE /me/locations` | rider | saved favorites |
| | `GET /geo/autocomplete?q=` | user | Places proxy (debounced, cached) |
| | `POST /geo/reverse` | user | lat/lng → address |
| Catalog | `GET /categories` | user | active categories + allowed vehicles |
| | `GET /categories/{id}/fares?vehicle_type=` | user | rate card view |
| Fare | `POST /fares/estimate` | rider | pickup, drop, category, vehicle_type → estimate + token |
| Booking | `POST /bookings` | rider | `estimate_id`, participants[] → REQUESTED |
| | `GET /bookings/{id}` | rider/driver owner | status, ETA, breakdown |
| | `GET /bookings?status=&cursor=` | user | history |
| | `POST /bookings/{id}/cancel` | rider | policy-evaluated refund |
| | `POST /bookings/{id}/participants/invite`, `POST /bookings/{id}/participants/accept` | rider | split fare |
| Driver | `POST /drivers/onboarding` | user | profile + docs upload init |
| | `POST /drivers/online`, `POST /drivers/offline` | driver | availability |
| | `POST /drivers/location` | driver | heartbeat + point (batch array) |
| | `GET /drivers/offers` (WS event + REST fallback) | driver | pending offers |
| | `POST /offers/{id}/accept`, `POST /offers/{id}/reject` | driver | 20 s TTL |
| | `POST /bookings/{id}/arrive`, `/start`, `/complete` | driver | transitions |
| | `GET /drivers/earnings?from=&to=` | driver | daily/weekly totals + trips |
| Tracking | `WS /ws` (events: `offer`, `booking`, `location`, `eta`) | user/driver | subscriptions authorized per booking |
| | `GET /bookings/{id}/track` (poll fallback) | rider | latest point + ETA |
| | `POST /bookings/{id}/share`, `DELETE /bookings/{id}/share` | rider | max 2 contacts |
| | `GET /public/trips/{token}` + `WS /public/ws/{token}` | token | read-only trip share |
| | `POST /safety/sos` | rider/driver | alert contacts + event log |
| Payment | `POST /bookings/{id}/pay` | participant | gateway order |
| | `POST /bookings/{id}/pay/split` | owner/participant | share intent |
| | `POST /webhooks/payments/{gateway}` | signature | idempotent |
| | `GET /bookings/{id}/invoice` | participant | pdf URL |
| Ratings | `POST /bookings/{id}/rating` | both | score 1–5 + comment |
| Disputes | `POST /bookings/{id}/disputes` | both | 48 h window |
| | `GET /disputes`, `GET /disputes/{id}` | owner | |
| | `POST /disputes/{id}/evidence` | owner | presign + attach |
| Admin | `GET /admin/drivers?verification_status=` | admin | |
| | `POST /admin/drivers/{id}/verify` | admin | approve/reject |
| | `GET/POST/PATCH /admin/rate-cards` | admin | effective-dated |
| | `GET/PATCH /admin/configs` | admin | windows, thresholds |
| | `GET /admin/disputes`, `POST /admin/disputes/{id}/resolve` | support/admin | |
| | `GET /admin/analytics/overview` | admin | KPIs |
| | `POST /admin/refunds/{id}/review` | admin | manual refund |

### 5.3 Key Payloads

**Fare estimate request/response**
```http
POST /api/v1/fares/estimate
{ "pickup": {"lat": 28.6139, "lng": 77.2090, "address": "..."},
  "dropoff": {"lat": 28.5355, "lng": 77.3910, "address": "..."},
  "category_id": "furniture", "vehicle_type": "3w" }
```
```json
{ "estimate_id": "est_01J...", "amount": "10.50", "currency": "USD",
  "distance_km": 5.0, "eta_minutes": 18,
  "breakdown": [
    {"label": "Base fare", "amount": "3.00"},
    {"label": "Distance (5.0 km × $1.50)", "amount": "7.50"},
    {"label": "Waiting after 5 min grace", "amount": "0.50/min when applicable", "type": "policy"}
  ],
  "expires_at": "2026-12-23T10:05:00Z" }
```

**Booking create response** returns full booking object; `status: "REQUESTED"`, `match_deadline_at`.

### 5.4 OpenAPI Contract (Core Operations)

The OpenAPI 3.1 file is generated from `packages/api-client/openapi.yaml`; this section is its review contract. Every endpoint has request schema, response schema, error codes and an example test.

**Booking object (response schema)**
```json
{
  "id": "bkg_01J...", "status": "EN_ROUTE_TO_PICKUP", "version": 4,
  "rider_id": "usr_01J...", "driver": {"id": "drv_01J", "name": "Ravi K.", "rating": "4.80", "vehicle_number": "DL-01", "vehicle_type": "3w"},
  "category_id": "furniture", "vehicle_type": "3w",
  "pickup": {"lat": 28.6139, "lng": 77.2090, "address": "..."},
  "dropoff": {"lat": 28.5355, "lng": 77.3910, "address": "..."},
  "distance_km": "5.00", "eta_seconds": 360,
  "estimate": {"amount": "10.50", "currency": "USD", "breakdown": [{"label": "Base fare", "amount": "3.00"}, {"label": "Distance (5.0 km × $1.50)", "amount": "7.50"}]},
  "final_fare": null, "waiting_charge": "0.00", "adjustments": [],
  "actions": {"can_cancel": true, "cancel_free": false, "can_pay": false, "can_rate": false, "can_dispute": false, "can_share": true},
  "timestamps": {"requested_at": "...", "accepted_at": "...", "en_route_at": "...", "match_deadline_at": "..."},
  "created_at": "...", "updated_at": "..."
}
```

`actions` is computed on the server from the state machine and refund policy, so client buttons always match backend rules.

**Allowed actions per status**

| Status | `can_cancel` | `cancel_free` | `can_pay` | `can_rate` | `can_dispute` | `can_share` |
|--------|--------------|---------------|-----------|------------|---------------|-------------|
| REQUESTED | yes | yes | no | no | no | no |
| ACCEPTED | yes | yes (if not en route) | no | no | no | no |
| EN_ROUTE_TO_PICKUP / ARRIVED_PICKUP | yes | no | no | no | no | yes |
| IN_TRANSIT | no (support only) | — | no | no | no | yes |
| COMPLETED | no | — | yes until captured | yes, once | yes, within 48 h of `completed_at` | ended |
| CANCELLED / EXPIRED | no | — | no | no | no | no |

**HTTP status usage**

| Code | When |
|------|------|
| 200 / 201 | Success |
| 400 `VALIDATION_ERROR` | Bad field format or missing field |
| 401 `AUTH_TOKEN_EXPIRED` / `UNAUTHENTICATED` | Token missing, invalid or expired |
| 403 `FORBIDDEN` | Role or ownership check failed |
| 404 `NOT_FOUND` | Resource does not exist or not visible to caller |
| 409 `ESTIMATE_EXPIRED` / `INVALID_STATE_TRANSITION` / `OFFER_EXPIRED` / `DISPUTE_ALREADY_OPEN` | Conflict with current state |
| 422 `VEHICLE_TYPE_NOT_ALLOWED` / `CATEGORY_INACTIVE` / `VEHICLE_CAPACITY_TOO_LOW` / `DISPUTE_WINDOW_CLOSED` / `NO_DRIVERS_AVAILABLE` | Valid request, business rule fails |
| 429 `RATE_LIMITED` | Limit hit; `Retry-After` header set |
| 503 `SERVICE_UNAVAILABLE` | Dependency down with fallback unavailable |

**Cancel request/response contract**
```http
POST /api/v1/bookings/{id}/cancel
Idempotency-Key: 01J... 
{ "reason": "plans_changed" }
```
```json
{ "booking_id": "bkg_...", "status": "CANCELLED",
  "refund": {"eligible": true, "mode": "AUTO", "amount": "10.50", "status": "PENDING", "sla_hours": null},
  "message": "You cancelled in time. A full refund of $10.50 is on the way." }
```
When a refund needs manual review: `refund.mode = "MANUAL"`, `refund.sla_hours = 48`, `refund.auto_partial_amount = "1.50"` (50% of base fare).

**Contract freeze rule:** OpenAPI and AsyncAPI specs are committed files. A PR that changes either needs a contract-test pass and client regeneration. Breaking changes use `/v2`.

### 5.5 WebSocket Message Contracts (AsyncAPI)

```text
Endpoint: wss://<api-host>/ws
Auth:     first frame {"type":"auth","token":"<access_jwt>"} within 5 s, else close 4401
Channels: "user" (auto after auth; offers + own booking events)
          "trip:<booking_id>" (rider/driver of that booking)
          "public_trip:<share_token>" (read-only share page)
Envelope: {"type": "...", "channel": "...", "ts": "2026-12-23T10:00:00Z", "data": {...}}
```

**Client → server**

| Message | Payload | Rule |
|---------|---------|------|
| `auth` | `{token}` | First frame only |
| `subscribe` | `{channel: "trip:<id>"}` | Server checks ownership; ack or `error` |
| `unsubscribe` | `{channel}` | — |
| `ping` | `{}` | Every 25 s; server answers `pong` |

**Server → client**

| Type | Data | Used by |
|------|------|---------|
| `snapshot` | Full booking object (same schema as REST) | Sent on subscribe; client replaces cache |
| `booking.updated` | `{booking_id, status, actions, timestamps}` | Rider + driver |
| `offer.created` | `{offer_id, booking_id, expires_at, pickup_distance_km, drop_distance_km, category, vehicle_type, estimated_fare}` | Driver |
| `offer.expired` | `{offer_id, reason}` | Driver |
| `location.updated` | `{booking_id, lat, lng, bearing, eta_seconds, distance_remaining_m}` | Rider share + trip channel |
| `eta.updated` | `{booking_id, eta_seconds, distance_remaining_m}` | Rider |
| `payment.updated` | `{booking_id, payment_status, amount}` | Rider |
| `error` | `{code, message}` | All |
| `pong` | `{ts}` | All |

**Close codes:** `4401` auth failed/expired, `4403` channel forbidden, `4429` too many connections, `1001` server restart (client reconnects).

**Reconnect rule:** backoff 1, 2, 4, 8, 16, 30 s with jitter. After reconnect: re-auth, re-subscribe, and refetch the booking snapshot (`GET /bookings/{id}`). The snapshot is always the source of truth; WS messages only update it. GPS ingest stays on REST (`POST /drivers/location`, batch up to 10 points).

---

## 6. Real-Time & Async Flows

### 6.1 Booking → Match → Track (sequence)

```mermaid
sequenceDiagram
    participant R as Rider App
    participant API as API Gateway
    participant B as Booking
    participant D as Dispatch
    participant DR as Driver App
    participant T as Tracking
    R->>API: POST /fares/estimate
    API->>B: compute (Fare Engine, cached rates)
    B-->>R: estimate + token (5 min)
    R->>API: POST /bookings (Idempotency-Key)
    API->>B: validate token, create REQUESTED, outbox
    B->>D: booking.requested
    D->>D: GEO search online drivers by type/capacity
    D->>DR: offer via WS/push (20 s TTL)
    DR->>D: accept
    D->>B: ACCEPTED (lock driver, unique constraint)
    B-->>R: WS booking accepted + driver info
    DR->>T: location heartbeat (15 s)
    T-->>R: WS location + ETA (every 30 s ETA refresh)
    T->>B: geofence arrival → ARRIVED_PICKUP
    DR->>B: start → IN_TRANSIT (waiting charge computed)
    DR->>B: complete → COMPLETED
    B->>API: invoice, payment capture, rating prompt
```

### 6.2 Event Catalog (SQS/SNS topics)

| Event | Producer | Consumers |
|-------|----------|-----------|
| `booking.requested` | Booking | Dispatch, Notification, Analytics |
| `booking.accepted` / `booking.cancelled` / `booking.expired` | Booking | Notification, Tracking, Analytics |
| `booking.arrived_pickup` / `booking.started` / `booking.completed` | Booking | Tracking, Payment, Notification |
| `driver.location.updated` (hot path Redis only; not queued) | Tracking | — |
| `payment.captured` / `payment.failed` / `refund.issued` | Payment | Notification, Analytics, Booking (invoice) |
| `dispute.opened` / `dispute.resolved` | Dispute | Notification, Admin alerts |
| `driver.verification.changed` | Admin | Dispatch, Notification |
| `safety.sos` | Safety | Notification (urgent), Ops alert |

Delivery: at-least-once; consumers idempotent by `event_id`; DLQ after 5 retries with alert.

### 6.3 Background Workers
| Worker | Schedule/Trigger | Job |
|--------|------------------|-----|
| Outbox publisher | continuous | publish committed events |
| Match expiry | continuous | expire REQUESTED at `match_deadline_at` |
| Inactivity auto-offline | 1 min | offline drivers with `last_seen` > 5 min or idle rule |
| Estimate cleanup | — | Redis TTL; DB archival after 24 h |
| ETA refresher | 10 s tick (active trips) | ETA recompute every 30 s per trip |
| Refund SLA | 15 min | auto 50% base fare partial refund after 48 h unprocessed |
| Payment reconciler | 5 min | pending auths, webhook gaps |
| Invoice email retry | on failure | up to 3 attempts |
| GPS archival & retention | daily | drop partitions > 90 days |
| Analytics refresh | 5 min | materialized views |

---

## 7. Non-Functional Implementation

### 7.1 Performance
| PRD Target | Implementation |
|------------|----------------|
| App cold start < 2 s | Hermes, inline requires, lazy screen loading, splash prefetch of auth state + config; measure p90 on mid-range Android |
| Fare estimate < 3 s | Parallel Places/route resolve; Google Routes with 2.5 s timeout + haversine fallback; Redis cache for repeated routes; rate card in memory |
| Tracking every 15–30 s | Driver foreground service (Android) / location updates (iOS) with adaptive interval; WS push to rider |
| API p95 < 500 ms | indexed queries, Redis cache, N+1 prevention, payload caps, connection pooling (PgBouncer); gateway metrics per route; spread across 3 AZs |

### 7.2 Scalability
- 5,000 concurrent trips: stateless API (auto-scaled on CPU/RPS), WS gateway scaled independently using Redis adapter (target 20k concurrent sockets per cluster, horizontal scale), DB write path limited to state transitions + batched GPS writes; SQS absorbs spikes.
- 10,000 MAU MVP: single RDS `db.r6g.large` Multi-AZ + 1 read replica is sufficient; load test at 2× peak (Sprint 12) with k6 (100 rps estimate mix, 5k WS connections).
- Partition `trip_locations` and `booking_events` by month; archive old partitions to S3.

### 7.3 Availability & DR
- Multi-AZ ECS + RDS Multi-AZ + ElastiCache; ALB health checks; 99.5% business-hours SLO with error budget alerts.
- Blue/green deploy via CodeDeploy: new task set receives 10% traffic for 5 min then shifts; automatic rollback on 5xx or latency breach.
- DB migrations: expand-contract only, backward compatible, run as separate one-off task before deploy; no destructive changes in same release.
- Backups: RDS PITR 7 days + daily snapshots; S3 versioning; restore drill in Sprint 12.
- Maintenance window Sat 02:00–06:00 UTC (avoid deploys inside window; if needed, alert users 24 h ahead).
- Graceful degradation: Maps down → haversine fallback + "ETA approximate" flag; payment gateway down → retry queue, trip can complete with pending payment; SNS down → OTP fallback queue + 503 with actionable message.

### 7.4 Security
- TLS 1.2+ everywhere (ALB, RDS, Redis in-transit); HSTS.
- Encryption at rest: RDS/S3/Redis with KMS CMK (AES-256); secrets in AWS Secrets Manager, rotated 90 days.
- AuthN/AuthZ per Section 3.1; IDOR tests on every resource route; admin routes behind IP allowlist/VPN + MFA.
- OTP: hashed (HMAC-SHA256) in Redis, never logged; phone numbers masked in logs.
- Input validation (zod/class-validator), parameterized queries, output encoding; OWASP ASVS L2 checklist in CI (SAST + dependency audit + DAST on staging).
- Payment: SAQ-A, no PAN/card data; webhook signature verification; amount recomputed server-side only.
- PII: log redaction policy; data access audit for admin; retention: GPS 90 days, disputes 3 years, financial records per tax law.
- Rate limiting + WAF managed rules (SQLi, XSS, bot).
- SDK key restriction: Google Maps keys restricted by package/bundle + API.

### 7.5 Usability & Accessibility
- Rider and driver apps: WCAG 2.1 AA — contrast ratios, 44 px touch targets, screen-reader labels, dynamic font scaling; admin console: full keyboard navigation and focus order.
- Onboarding < 3 min to first booking: 3 screens (phone OTP → role → home), saved address shortcut, OTP auto-read where permitted.
- Error UI: message from API `error.message` shown with a single action button (e.g., "Try again", "Change vehicle").
- i18n-ready (string resources), English for MVP.

### 7.6 Observability
- OpenTelemetry traces (request id propagated from gateway → services → DB/external); 10% head sampling, 100% on errors.
- RED metrics per endpoint + queue depth + WS connection gauge + dispatch match time histogram + payment success rate.
- SLO dashboards and alerts: API p95 > 500 ms (5 min), 5xx > 1% (5 min), match queue age > 3 min, refund SLA breaches, DLQ > 0, WS error rate.
- Structured JSON logs with `request_id`, `booking_id`, `user_id` (hashed), level; PII redaction.
- Audit: `admin_audit_logs` for every admin mutation.

### 7.7 Environments & Delivery
- `dev`, `staging`, `prod` separated accounts/VPCs; staging uses sandbox payment gateway + test maps key.
- IaC (Terraform modules: network, ecs-service, rds, redis, s3, sqs); no console drift.
- CI gates: lint, typecheck, unit tests, contract tests, SAST, migration dry-run; CD to staging auto, prod manual approve + blue/green.
- Seed script for PRD test data (Section 11.D): 4 categories, 3×3w + 3×4w vehicles, 5 users (Riders 1–2, Drivers 1–2, Admin), sample bookings A–D.

### 7.8 Security Control Matrix, Threat Model & SLOs

**Data classification**

| Class | Examples | Controls |
|-------|----------|----------|
| Secret | OTP codes, JWTs, gateway keys, DB credentials | Secrets Manager; hashed in Redis/DB; never logged; rotated 90 days |
| PII | phone, email, name, saved addresses, GPS history, KYC documents | AES-256 at rest, TLS 1.2+, least-privilege IAM, redacted logs, retention limits, signed URLs |
| Financial | payments, refunds, ledger, invoices | append-only ledger, admin audit log, restricted role, reconciliation job |
| Public | categories, rates, trip-share view (token-scoped) | caching allowed; no PII on share page beyond first name + vehicle number |

**Threat model (top risks and controls)**

| Threat | Vector | Control | How verified |
|--------|--------|---------|---------------|
| Account takeover | OTP brute force, refresh token theft | 5 attempts + 30 s cooldown + rate limit; rotating refresh with reuse detection; tokens in Keychain/Keystore | Auth unit tests + DAST on staging |
| IDOR on booking/trip/dispute | Guessing another user's id | UUIDv7 ids; ownership check in service layer on every route | Automated authorization test matrix per route |
| Fare manipulation | Client sends price or amount | Server recomputes; signed estimate token; payment amount mismatch → 422 | Unit + contract tests |
| Webhook forgery | Fake payment callback | HMAC signature verify; `webhook_events` event-id dedupe; IP allowlist where gateway supports | Integration test with sandbox |
| GPS spoofing / collusion | Mock location from driver app | Mock-location flag from driver app; accuracy filter (> 50 m discarded); weekly Ops report of anomalies | Client check + Ops review |
| Trip-share link leak | Forwarded link | 32-byte random token, only hash stored, read-only minimal data, expiry trip end + 30 min, rider revoke button | E2E share test |
| KYC document exposure | Public S3 URL | Private bucket, SSE-KMS, 5 min signed URLs, MIME/size allowlist, malware scan | Security review checklist |
| Privilege escalation | Admin route misuse | MFA, role guard, IP allowlist/VPN, audit log, confirmation diff on money/rate actions | Access review before pilot |
| Log leakage | Phone, token in logs | Redaction allowlist in logger; CI grep check for phone/token patterns in test logs | CI check + log audit |

**SLOs and alerts**

| SLI | SLO | Alert rule |
|-----|-----|------------|
| API availability (business hours) | 99.5% | Fast burn over 5 min → page on-call |
| API p95 latency | < 500 ms | 5 min above threshold → Slack + on-call |
| Dispatch match success within 15 min | ≥ 85% | Hourly below 75% → Ops alert |
| Payment success rate | ≥ 95% | 30 min below 90% → Payments alert |
| Tracking freshness (rider sees point aged ≤ 30 s) | ≥ 95% of active trips | Session stale > 60 s → Tracking alert |
| Refund SLA | 100% processed or auto-partial by 48 h | Any breach → Ops alert |
| Driver app crash-free sessions | ≥ 99.5% | Daily below target → Eng alert |

**Backup and DR:** RPO ≤ 5 min (RDS point-in-time recovery), RTO ≤ 60 min (ECS multi-AZ redeploy + RDS restore). Restore drill exit: bookings table restored to staging in ≤ 60 min with a written evidence record. KYC documents and invoices have S3 versioning; cross-region replication is optional at pilot.

---

## 8. Requirement Traceability

| PRD Req | Component(s) | Primary Table/API | Sprint |
|---------|--------------|-------------------|--------|
| FR-01 On-demand booking | Booking, Dispatch | `bookings`, `POST /bookings` | 5–6 |
| FR-02 Fare estimate | Fare Engine | `fare_estimates`, `POST /fares/estimate` | 3–4 |
| FR-03 Live tracking | Tracking | `trip_locations`, WS `/ws`, `GET /bookings/{id}/track` | 9–10 |
| FR-04 Cancel/reschedule | Booking, Payment | `POST /bookings/{id}/cancel` | 5–6, 9 |
| FR-05 Item categories | Catalog/Fare | `categories`, `rate_cards` | 3–4 |
| FR-06 Fixed display | Fare Engine, client | estimate breakdown | 3–4 |
| FR-07 Distance pricing | Fare Engine | formula | 3–4 |
| FR-08 Waiting charge | Booking/Fare | `waiting_charge`, configs | 3–4, 5 |
| FR-09 Fare split | Payment | `booking_participants` | 9–10 |
| FR-10 Rider profile | Auth | `users`, `locations` | 1–2 |
| FR-11 Driver profile | Auth/KYC | `drivers`, `vehicles`, `driver_documents` | 1–2, 7 |
| FR-12 Address support | Maps integration | `/geo/*` | 7–8 |
| FR-13 Digital payment | Payment | `payments` | 9–10 |
| FR-14 Split payment | Payment | participants + ledger | 9–10 |
| FR-15 Invoice | Payment/SES | `invoices` | 9–10 |
| FR-16 Refunds | Payment | `refunds`, SLA worker | 9–11 |
| FR-17 Driver verification | KYC/Admin | verification queue | 7, 10–11 |
| FR-18 Trip share | Tracking | `trip_shares` | 10–11 |
| FR-19 Emergency | Safety/Notification | `safety_events` | 10–11 |
| FR-20 Disputes | Dispute | `disputes`, `dispute_evidence` | 10–11 |
| FR-21 Rate management | Admin | `rate_cards` | 3–4 |
| FR-22 Vehicle categories | Admin | `vehicles`, `categories` | 1–2 |
| FR-23 Alert windows | Admin/Config | `configs` | 1–2, 5 |

---

## 9. Sprint Technical Plan (mapped to PRD Phase 1)

| Sprint | Technical Deliverables |
|--------|------------------------|
| 0 (1 week) | Confirm gates FR-02/04/05; provision AWS accounts, Terraform baseline, repo, CI; API contract v0; seed data script; ADR set |
| 1–2 | Monorepo scaffold (apps: api, rider, driver, admin); Postgres/Redis migrations; Auth service (OTP via SNS, JWT, RBAC); `users`, `drivers`, `vehicles`, `categories`, `rate_cards`, `configs`; UI shells; seed per PRD §11.D |
| 3–4 | Fare Engine + estimate token; Maps integration (Places/geocode/routes); Admin rate card & category endpoints; unit tests for fare fixtures A–D; rate cache invalidation |
| 5–6 | Booking state machine; dispatch + offer flow (WS); driver accept/reject; cancel policy + auto-refund trigger; estimate expiry/re-estimation hooks; integration tests; contract freeze for apps |
| 7–8 | Driver app: onboarding upload (KYC), online/offline toggle, offer push handling, location background service, navigation deep link, earnings; address autocomplete + saved locations; Driver verification admin queue |
| 9–10 | Rider app: booking UI, live tracking map + WS, payment gateway integration (UPI/cards), split payments, invoices, history, ratings; payment webhooks + reconciler |
| 10–11 | Trip sharing + public viewer, SOS, dispute flow + 48 h window, evidence bundle, refund SLA worker, dispute admin console; KYC checks complete |
| 12 | k6 load test (5k concurrent trips / 2× peak), backup/restore drill, security review + pen-test fixes, blue/green rollout dry run, runbooks, pilot prep |

---

## 10. Testing Strategy

| Level | Scope | Tools |
|-------|-------|-------|
| Unit | Fare formula, cancel/refund policy matrix, state machine guards, split rounding, 48 h SLA logic, config validation | Vitest/Jest |
| Integration | Booking + dispatch with Redis/Postgres testcontainers; payment gateway sandbox webhooks; maps mocked + fallback path | Testcontainers, MSW |
| Contract | OpenAPI schema validation between clients and API; WS message schemas | OpenAPI + AsyncAPI |
| E2E critical paths | Sign-up → estimate → book → accept → track → complete → pay → rate; cancel/refund; dispute; trip share | Detox (mobile) / Playwright (admin) on staging |
| Load | 5k concurrent WS, 100 rps estimate mix, dispatch burst; p95 < 500 ms; match time P95 < 60 s | k6 |
| Security | SAST, dependency scan, DAST, IDOR/authz matrix, webhook signature tests | CI + staging |
| Non-functional checks | Cold start p90 < 2 s on mid-range Android; restore drill; accessibility audit | Device lab, axe, manual |

Test fixtures: PRD Appendix D (Categories, Vehicles, Users, Bookings A–D).

---

## 11. Risks & Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| Driver supply too low → match SLA misses (KPI 85%) | Pilot fails | Match radius widening waves, driver onboarding incentives, monitor match funnel from day 1 |
| GPS drift/battery drain | Bad tracking, driver churn | Adaptive sampling, accuracy filtering (>50 m discarded), foreground service optimisation |
| Payment gateway outage | Blocked trips | Retry queue + "pay later" within 24 h for trusted riders, secondary gateway adapter ready |
| Maps cost/latency | Fare latency > 3 s | Route caching, request batching, timeout + haversine fallback, budget alerts |
| Fare deviation disputes | Trust loss | Store evidence (`fare_adjustments`, GPS, route hash), show breakdown, cap adjustments at +10% without review trigger |
| Refund SLA auto-50% misapplied | Financial loss | Reviewer queue alerts at 36 h; auto-action only if not processed; audit log |
| PII / KYC data leak | Legal | Encryption, least-privilege IAM, signed URLs, retention policy, pen test |
| Two-driver double accept | Data inconsistency | Redis lock + DB partial unique index + idempotent accept handler |

---

## 12. Open Technical Decisions

| Decision | Owner | Needed by | Default if unresolved |
|----------|-------|-----------|-----------------------|
| Payment gateway final pick (Razorpay vs Stripe) & merchant entity | Payments + Finance | Sprint 2 | Razorpay adapter behind interface |
| Driver payout flow (instant vs weekly settlement) | Finance | Sprint 8 | Weekly batch ledger payout (manual MVP trigger) |
| OTP provider fallback (SNS primary, secondary?) | Ops + Eng | Sprint 1 | SNS only; queue on failure |
| Hosting region + data residency | Product + Legal | Sprint 0 | `ap-south-1` |
| SMS sender ID / DLT template registration | Ops | Sprint 2 | Blocking for Indian pilot |
| Surge pricing hook (post-MVP) | Product | Post-pilot | `pricing_config` supports multiplier, disabled |
| Scheduled booking schema readiness | Product | Sprint 6 | Nullable `scheduled_for` column, UI hidden |

---

## 13. UI/UX Design

### 13.1 Design Principles
1. **Price first, no surprises.** Show the full fare breakdown before Confirm. Show any later change with its reason.
2. **One primary action per screen.** Each screen has one filled primary button. Secondary actions use text buttons or an overflow menu.
3. **Trust is visible.** Show driver photo, rating, vehicle number and vehicle type at the moment of assignment.
4. **Plain words.** Use "pickup", "drop-off", "2 boxes", not jargon. Messages follow FR usability rules: ≤ 2 sentences, no technical terms, one action button.
5. **One-hand use.** Primary actions sit in the bottom 35% of the screen. Touch targets are ≥ 48 px.
6. **Safe for motion.** A trip is often done while standing on a street. Use big type, high contrast, few choices, and clear status text.
7. **Recoverable.** Every wait shows progress or a countdown. Every error offers retry or an exit.

### 13.2 Design Tokens
Shared by mobile apps and admin console (`packages/design-tokens`, exported as JSON; Figma library is the source of truth).

| Token group | Values |
|-------------|--------|
| **Brand — Cargo Blue** | `primary-700 #1E3A8A`, `primary-600 #1D4ED8` (default action), `primary-100 #DBEAFE`, `primary-50 #EFF6FF` |
| **Accent — Cargo Amber** | `accent-500 #F59E0B` (driver offers, attention), `accent-100 #FEF3C7` |
| **Semantic** | `success #059669`, `warning #D97706`, `danger #DC2626`, `info #0284C7`; each has a `-50` background variant for banners |
| **Neutrals** | `ink #0F172A` (text), `slate #475569` (secondary), `muted #94A3B8` (placeholder), `line #E2E8F0`, `canvas #F8FAFC`, `white #FFFFFF` |
| **Typography** | Inter (fallback: system font). Display 28/34, H1 24/30, H2 20/26, H3 17/24, Body 15/22, Caption 13/18, Button 16/20 semibold. Min body size 15 for outdoor reading |
| **Spacing** | 4-pt grid: 4, 8, 12, 16, 20, 24, 32, 40 |
| **Radius** | sm 8, md 12, lg 16, pill 999 |
| **Elevation** | 0 flat, 1 card `0 1 3 rgba(15,23,42,.08)`, 2 sheet `0 8 24 rgba(15,23,42,.16)` |
| **Motion** | 150 ms enter / 200 ms exit, ease-out; map camera 400 ms; turn off with reduced-motion setting |
| **Icons** | Lucide (web) / Lucide React Native (mobile), 24 px default, 20 px inline |
| **Focus ring** | 2 px `primary-600` offset 2 px (web and keyboard) |

Contrast rule: all text meets WCAG 2.1 AA (4.5:1 body, 3:1 large). Status never uses color alone — pair color with icon + text.

### 13.3 Information Architecture & Navigation

**Rider app** — 3 bottom tabs: `Book` (home map), `Trips`, `Account`. Booking is a modal stack over the tabs.

```mermaid
flowchart LR
    T[Tabs: Book / Trips / Account] --> H[Home map + Where to?]
    H --> L[Choose pickup & drop-off]
    L --> C[Choose item category]
    C --> V[Choose vehicle 3w/4w]
    V --> F[Fare estimate sheet]
    F --> S[Searching for driver]
    S --> TR[Tracking trip]
    TR --> P[Pay]
    P --> R[Rate driver]
    TR -. share .-> TS[Public trip-share page]
    TR -. cancel .-> X[Cancel + refund status]
    Trips --> TD[Trip detail / invoice / dispute]
```

**Driver app** — 3 bottom tabs: `Home` (map + online switch), `Earnings`, `Account`. Offers and active trip are full-screen overlays.

**Admin console** — left sidebar: `Dashboard`, `Drivers` (verification queue), `Bookings`, `Disputes`, `Refunds`, `Rate Cards`, `Config`. Top bar: environment badge, search, admin menu. Filters live in the URL so views can be shared and bookmarked.

### 13.4 Screen Specifications — Rider App

| # | Screen | Key elements | Must-handle states |
|---|--------|--------------|--------------------|
| R1 | Phone entry | Country code (default +91), phone field, "Continue" | Invalid phone, rate limit ("Try again in 30 s") |
| R2 | OTP verify | 6 digit boxes, auto-read from SMS, resend timer, change number | Wrong code, expired code, resend disabled countdown |
| R3 | Home map | Map with pickup pin, "Where to?" search bar, saved address chips (Home, Work), last trip shortcut | Location permission denied → manual address entry; GPS off banner |
| R4 | Address picker | Search field with autocomplete, "Set on map" pin mode, save-as-favorite toggle (Home/Store/Landmark), current-location button | No results → "Enter address manually"; no network → recent addresses |
| R5 | Category select | 4 cards with icon + example items: Furniture, Appliance, Bulk, General | Category inactive (hidden); note shown when category needs a 4-wheeler |
| R6 | Vehicle select | 3-wheeler (up to 500 kg) and 4-wheeler (up to 1,200 kg) cards with price preview; disallowed options disabled with reason text (FR-05) | Loading price (< 3 s skeleton); estimate failure → retry |
| R7 | Fare estimate sheet | Total fare, distance, ETA, expandable breakdown (base + per-km + waiting policy line), validity countdown "Price held 4:59", split-fare link, primary "Confirm booking" | Expired estimate → auto-refresh with notice; error → retry button |
| R8 | Searching for driver | Radar animation, "Finding a nearby driver", elapsed timer, cancel button, cancel-policy note | No driver at 15 min → expired screen with "Try again" and vehicle change; cancel confirms refund rule |
| R9 | Trip tracking | Full-screen map with vehicle marker + route line; bottom sheet: driver card (name, rating, vehicle number, type), ETA, status timeline (Assigned → On the way → Arrived → Moving → Done), "Share trip" and SOS buttons | WS disconnected → "Reconnecting…" chip + polling fallback; driver cancels → reassign or refund screen |
| R10 | In transit | ETA to drop-off, fare summary, waiting-charge notice if grace passed | Route deviation/re-estimate → new fare shown with a reason and confirm note (FR-02) |
| R11 | Payment | Final fare with any adjustment lines highlighted, method picker (UPI, card, wallet), split shares with paid/pending chips, "Pay $X" | Processing spinner, failure → "Payment failed. Try another method." + Retry; network lost → payment stays pending with retry |
| R12 | Rating | 5-star row, optional comment, "Submit" / "Skip" | Already rated state |
| R13 | Trips list | Cards: date, route short text, category, vehicle, fare, status chip; filter by status | Empty state with "Book your first trip" |
| R14 | Trip detail | Map snapshot, fare breakdown, invoice download, dispute button (visible only within 48 h of completion), share again | Invoice not ready → "Preparing…" + auto retry; dispute window closed → disabled with reason |
| R15 | Dispute form | Issue type chips (Fare / Quality / Damage / Other), description, photo add (max 5), 48 h window note | Upload error, submit success → tracking status |
| R16 | Account | Profile, saved addresses, emergency contacts (max 2), trip-share toggle, logout, delete account | — |
| R17 | Public trip share (web) | Read-only map, ETA, status, vehicle number, "This link stops working when the trip ends" note | Trip ended/expired → "This trip has ended" page |

### 13.5 Screen Specifications — Driver App

| # | Screen | Key elements | Notes |
|---|--------|--------------|-------|
| D1 | Onboarding & KYC | Step list: profile → license → RC → insurance → permit → inspection photos; upload with preview | Shows verification status and rejection reason; cannot go online until approved |
| D2 | Home | Map, large Online/Offline switch, today's earnings, acceptance summary | Online requires location permission, verified status, and no active booking |
| D3 | Offer overlay | Pickup distance, drop distance, category, estimated fare, 20 s countdown ring, big Accept (green) / Decline buttons | Sound + vibration; auto-decline on timeout; one offer at a time |
| D4 | Active trip | Step-driven: Navigate to pickup → Arrived → Start trip → Complete; map with route; waiting timer after 5 min grace showing $0.50/min | Waiting amount visible to driver; "Call support" not in MVP |
| D5 | Earnings | Today / this week totals, per-trip list with fare and status | Pull to refresh |
| D6 | Account | Vehicle info, documents with expiry dates, rating, logout | Low-rating warning banner at < 4.0 |

**Offer overlay wireframe (driver)**
```text
+--------------------------------------+
|  New trip request            (15s)   |
|  oooooooooooooooooooooooooooooooooo  |  <- countdown ring
|                                      |
|  Pickup 1.2 km  •  Drop 5.0 km       |
|  Furniture  •  3-wheeler             |
|                                      |
|  Estimated fare        $10.50        |
|                                      |
|  [       Accept       ]  [ Decline ] |
+--------------------------------------+
```

### 13.6 Screen Specifications — Admin Console

| Screen | Content | Actions |
|--------|---------|---------|
| Dashboard | KPI cards (bookings, revenue, active drivers, cancel rate, match success, avg rating), line chart bookings/day, bar chart revenue/day | Date range picker; auto-refresh 5 min |
| Drivers → Verification Queue | Table: driver, vehicle, docs status, submitted age; SLA sort | Row opens detail: doc previews (signed URLs), approve / reject with reason |
| Driver detail | Profile, rating, trips count, document list with expiry, online history | Suspend / reactivate (audited) |
| Rate Cards | Table by category × vehicle: base, per-km, effective date; version history | Create new version (future-dated), edit draft; validation prevents negative values; effective-date must be future |
| Bookings | Search by id / phone / date; status filter; timeline and fare breakdown | Link to payment and dispute |
| Disputes | Queue with SLA countdown chips; filters by status/category | Detail with evidence bundle; resolve: refund amount / no action / warning; notes required |
| Refunds | Manual review queue, SLA due timer | Approve / reject / partial amount; auto-SLA rule explained on row |
| Config | Grouped forms (windows, pricing policy, dispatch, safety) | Save with confirmation; diff preview before commit |

### 13.7 Cross-Cutting UI States

| State | Rule |
|-------|------|
| Loading | Skeletons for lists and sheets; spinners only on buttons and short waits; no blank screen > 300 ms |
| Empty | One icon, one line of explanation, one action (e.g., "No trips yet" + "Book a trip") |
| Error | Inline card with API `error.message` + action button (Retry / Change vehicle / Contact support link). Never show codes or stack traces to end users |
| Offline | Top banner "No internet. We will try again." Inputs disabled where unsafe; GPS points queued |
| Permission | Explain value before system prompt ("We use your location to find nearby drivers"); fallback path when denied |
| Destructive | Confirmation sheet with the rule and consequence in plain words ("Cancel now and get a full refund of $10.50") |
| Long wait | Show progress + expected wait ("Usually 30–60 s") + cancel |

### 13.8 Microcopy Rules
- Fare labels: "Base fare", "Distance (5.0 km × $1.50)", "Waiting (first 5 min free, then $0.50/min)".
- Countdown: state what happens at zero ("Price held for 4:59", "Auto-declined in 0:12").
- Refund: "You cancelled within 5 minutes. A full refund of $10.50 is on the way. It can take 5–7 working days to reach your account."
- Re-estimate: "Route changed. The new fare is $11.20 because the trip is 1.5 km longer."
- Avoid: "OTP", "ETA" without context on first use ("arrival time (ETA)"), "authorization", "gateway", "latency".

### 13.9 UX Success Measures

| Measure | Target | How measured |
|---------|--------|--------------|
| Time from first open to first booking | < 3 min | Analytics event funnel |
| Taps from Home (saved address) to Confirm | ≤ 5 | Flow review |
| Fare-estimate abandonment | < 20% | Funnel drop-off |
| Tracking connection recovery after network loss | < 5 s | Client telemetry |
| Payment retry success | ≥ 90% of failed payments | Gateway events |
| Accessibility audit | 0 critical WCAG 2.1 AA findings | Audit before Sprint 12 |

### 13.10 Low-Fidelity Wireframes (Highest-Risk Screens)

These wireframes are the layout contract. Hi-fi art must keep the same order of elements, primary button position and all states in Section 13.7.

**R3 — Rider Home**
```text
+----------------------------------------+
|  Cargo              [Home] [Work]      |
+----------------------------------------+
|                                        |
|           . - ~ ~ ~ - .                |
|       (   MAP: pickup pin   )          |
|           ' - . _ . - '                |
|                 (pin)                  |
+----------------------------------------+
|  Where to?                          >  |
+----------------------------------------+
|  Recent: Store -> Home        $10.50  |
+----------------------------------------+
|  [ Book ]      [ Trips ]    [ Account ]|
+----------------------------------------+
```

**R7 — Fare estimate sheet**
```text
+----------------------------------------+
|  Furniture  •  3-wheeler               |
|  Home -> Store                          |
|  5.0 km  •  ~18 min                    |
|  ------------------------------------  |
|  Total fare                   $10.50   |
|  Base fare                     $3.00   |
|  Distance (5.0 km x $1.50)     $7.50   |
|  Waiting: first 5 min free,            |
|  then $0.50 per minute                 |
|  ------------------------------------  |
|  Price held for 4:59                   |
|  Split fare with others             >  |
|  [         Confirm booking          ]  |
+----------------------------------------+
```

**R9 — Trip tracking**
```text
+----------------------------------------+
| [<] On the way         [Share] [SOS]   |
|                                        |
|        MAP: route line + vehicle       |
|                                        |
+----------------------------------------+
|  Arrival in ~6 min                     |
|  (photo) Ravi K.   * 4.8               |
|  DL-01  •  3-wheeler tempo             |
|  Assigned -- On the way -- Arrived ... |
|  [          Cancel booking          ]  |
+----------------------------------------+
```

**R11 — Payment**
```text
+----------------------------------------+
|  Pay for trip                          |
|  Total                        $10.50   |
|  Route changed: +$0.70 (1.5 km longer) |
|  Split: You $5.25 | Asha paid $5.25    |
|  Pay with                              |
|   (o) UPI                              |
|   ( ) Card                             |
|   ( ) Wallet                           |
|  [            Pay $10.50           ]   |
+----------------------------------------+
```

**Cancel confirmation (R8/R9)**
```text
+----------------------------------------+
|  Cancel this booking?                  |
|  You are within 5 minutes. You get a   |
|  full refund of $10.50. The driver is  |
|  told right away.                      |
|  [ Keep booking ] [ Cancel & refund ]  |
+----------------------------------------+
```

**Admin — Verification queue**
```text
+--------+-------------------------------------------+
| Side   | Drivers / Verification queue   [filters]  |
| nav    |-------------------------------------------|
| Dash   | Driver    Vehicle  Docs  Age       |
| Drivers| Ravi K.   DL-01    3/3   6 h  [Review]   |
| Disputes| Imran M. TR-01    4/4   2 d  [Review]   |
| Rates  |                                           |
+--------+-------------------------------------------+
```

### 13.11 Component Inventory (`packages/ui`)

Each component ships with tests and all listed states before its first screen uses it.

| Component | Used on | Required states |
|-----------|---------|-----------------|
| Button / IconButton | all | default, pressed, disabled, loading, focus |
| TextField / FormField | auth, dispute, admin forms | default, focus, error, disabled, helper |
| OTPInput | R2 | empty, partial, error, complete |
| AddressSearch | R4 | idle, loading, results, empty, error |
| MapCanvas | R3, R7, R9, D2, D4 | loading, permission denied, ready, offline |
| BottomSheet | R7, R9, offer | closed, half, full, dragging |
| CountdownRing | R7, R8, D3 | running, warning (< 5 s), expired |
| FareBreakdown | R7, R11, R14, admin | estimate, final, adjusted lines, split shares |
| DriverCard | R9, admin | with photo, no photo, verified badge |
| StatusTimeline | R9, admin booking | each booking status |
| StatusBadge / Chip | all | active, neutral, success, warning, danger |
| Banner | all | info, success, warning, error, offline |
| EmptyState / Skeleton | lists | each empty and loading case |
| ConfirmSheet | cancel, refund, destructive admin | default, danger, processing |
| RatingStars | R12, D6, admin | read-only, input, invalid |
| UploadTile | R15, D1 | idle, uploading, done, failed, too large |
| PaymentMethodRow | R11 | available, selected, disabled |
| KpiCard / DataTable / Drawer / SlaBadge | admin | loading, empty, error, populated |
| Toast | all | success, error, undo (non-money only) |

### 13.12 Design Delivery Gates (so no sprint waits on art)

| Gate | Output | Owner | Due | Exit criteria |
|------|--------|-------|-----|---------------|
| G0 | Figma library: tokens + core components in all states | Design | End Sprint 0 | Tokens JSON committed; component states match 13.2 and 13.11 |
| G1 | Hi-fi screens R3–R11, R13–R14, D1–D4 | Design | End Sprint 1 | PM + Eng sign-off; all copy in `en.json` string file |
| G2 | Admin console hi-fi (dashboard, queues, forms) | Design | End Sprint 3 | Same sign-off rule |
| G3 | Usability test: 5 riders + 3 drivers on clickable flow | UX + Ops | Sprint 5 | Task success ≥ 80%; critical issues fixed before Sprint 6 |
| G4 | Accessibility audit (both apps + admin) | QA | Sprint 11 | 0 critical WCAG 2.1 AA issues |

Rule: engineering starts a screen from the TRD layout + wireframe + tokens as soon as G0 is met. Art polish does not block a sprint; a missing state from 13.7 or 13.11 blocks review of that screen.

---

## 14. Frontend Architecture & Design System

### 14.1 Monorepo & Shared Packages

```text
repo/
├── apps/
│   ├── api/                 # NestJS backend (Section 2.3)
│   ├── rider/               # React Native app
│   ├── driver/              # React Native app
│   └── admin/               # React web console
├── packages/
│   ├── design-tokens/       # JSON tokens exported from Figma, built to RN + CSS variables
│   ├── ui/                  # Shared React Native components + web primitives
│   ├── api-client/          # Generated from OpenAPI (types + typed fetch wrapper)
│   ├── validation/          # zod schemas shared by client and server
│   ├── analytics/           # Event names + typed tracking facade
│   └── config/              # eslint, tsconfig, prettier
└── services/                # workers, seed scripts
```

**Rule:** design tokens and API types are generated, not copied. A component uses only tokens — no raw hex values or pixel magic numbers in feature code.

### 14.2 React Native Apps (Rider + Driver)

| Concern | Decision |
|---------|----------|
| Framework | React Native 0.76 + TypeScript strict, Hermes, New Architecture enabled |
| Navigation | React Navigation: native stack for flows, bottom tabs for roots; deep links `cargo://booking/{id}`, `cargo://trip-share/{token}` |
| Server state | TanStack Query (cache keys `['booking', id]`, `['categories']`, `['estimate', params]`); WS events write into the query cache |
| Client state | Zustand for session/UI only (active booking draft, sheet visibility). No fare or state-machine logic on the client |
| Forms | react-hook-form + zod schemas from `packages/validation` |
| Secure storage | Tokens in Keychain (iOS) / EncryptedSharedPreferences (Android) via `react-native-keychain`; never AsyncStorage |
| Maps | `react-native-maps` (Google provider); custom markers for pickup, drop-off, vehicle; polyline from route; `fitToCoordinates` with safe-area padding |
| Location | Driver: background location with foreground-service notification (Android) + "Always allow" rationale screen (iOS); adaptive interval 15 s en route / 30 s in transit; stop on offline |
| Real-time | WebSocket wrapper with exponential backoff (1 → 30 s), 25 s heartbeat ping, resume by refetching `/bookings/{id}` after reconnect; poll every 5 s as fallback when WS down |
| Push | FCM + Notifee: offer (high priority, sound, full-screen intent), status changes, arrival |
| Images | Driver photo via CDN with size variants; placeholders for missing photo |
| Analytics | Typed events: `estimate_viewed`, `booking_confirmed`, `match_started`, `driver_assigned`, `trip_completed`, `payment_started`, `payment_succeeded`, `rating_submitted`, `dispute_opened` |

Feature-based structure (rider shown; driver mirrors it):
```text
apps/rider/src/
├── app/            # navigation, providers, query client, ws provider
├── features/
│   ├── booking/    # address, category, vehicle, estimate, confirm
│   ├── matching/   # searching screen, offer status
│   ├── trip/       # tracking, timeline, share, sos
│   ├── payment/    # methods, split, retry
│   ├── trips/      # history, detail, invoice, dispute
│   └── account/    # profile, addresses, contacts
└── shared/         # theme adapter, hooks, formatters, ErrorBoundary
```

### 14.3 Frontend Rules
- **Server is the authority.** Never compute final fare, refund amount, or allowed state transition on the client. Client shows the server breakdown and the server's allowed actions (`actions` array in booking response: `can_cancel`, `can_pay`, `can_dispute`), so UI policy matches backend policy.
- **No optimistic money.** Payment and refund states update only after server confirmation; show pending state.
- **Nice-to-have optimistic UI** allowed for address save and rating submit.
- **API client** injects JWT, handles a single-flight refresh on 401 with request replay, maps `error.code` to UI handling. All mutating calls pass an `Idempotency-Key` generated client-side.
- **One ErrorBoundary per feature** with a recovery screen (reload booking state) and Sentry report.

### 14.4 Performance Plan (matches PRD targets)

| Target | Technique | Budget |
|--------|-----------|--------|
| Cold start < 2 s | Hermes bytecode, `inlineRequires`, lazy-load non-home screens, splash while auth + `/config` prefetch runs, no heavy SDK init before first frame | JS bundle ≤ 2 MB compressed; TTI ≤ 1.5 s mid-range Android |
| Smooth maps | Memoized markers, throttle location-driven state updates to 1 Hz for camera, no full re-render on each GPS tick | JS thread frame drops < 5% during tracking |
| Long lists | FlatList virtualization, `getItemLayout`, image thumbnails | — |
| Estimate < 3 s | Show skeleton at once; single request; disable Confirm until valid; if > 3 s show "Still checking…" | p95 API < 500 ms |
| Network use | gzip/br, ETag on static config, debounce address search 300 ms, min 2 chars | — |

### 14.5 Web Admin Console
- React 18 + Vite + TypeScript, Tailwind CSS with CSS variables from `design-tokens`, Radix UI primitives (dialogs, dropdown, tabs), TanStack Query + Table, Recharts, react-hook-form + zod.
- Tables: server-side pagination/sort/filter via URL query; sticky header; row skeletons; bulk actions only where safe (none for money).
- Guarded routes by role (`ADMIN`, `SUPPORT`, `OPS`); MFA step before console access; session idle timeout 30 min.
- Audit-sensitive actions (rate card publish, refund approve, driver verify) show a confirmation dialog with a before/after diff.
- Full keyboard operation: Tab order, Enter to open row, Esc to close dialog, focus trap in dialogs, visible focus ring.

### 14.6 Accessibility Implementation
- Mobile: every touchable has `accessibilityRole`, `accessibilityLabel`, `accessibilityState`; dynamic type up to 200% without clipped buttons; live region announces trip status changes; respect reduce motion; min contrast 4.5:1.
- Web admin: semantic landmarks, labels bound to inputs, error text linked with `aria-describedby`, focus returns to trigger on dialog close.
- Test in CI: eslint-plugin-react-native-a11y (mobile), axe-core (admin), plus manual screen-reader pass each sprint.

### 14.7 Frontend Testing & Quality Gates

| Layer | Tool | Coverage focus |
|-------|------|----------------|
| Component/unit | Jest + React Native Testing Library | Offer countdown, fare sheet countdown/expiry, cancel dialog copy, payment states |
| Web unit | Vitest + Testing Library | Table filters, rate card form validation, dispute form |
| E2E smoke (mobile) | Maestro on staging build | Login → book → pay happy path; cancel flow; driver accept flow |
| E2E (admin) | Playwright | Verify driver, publish rate card, resolve dispute |
| Design system | Storybook (web) + showcase screen (mobile) | Every component in default/disabled/error/loading |
| Visual sanity | Screenshot snapshots on PR for `packages/ui` | Token and layout drift |
| Performance | Flashlight / custom startup trace in CI on reference Android device | Cold start budget |

CI gates: typecheck, lint, unit tests, bundle-size check (fail on > 10% growth), accessibility lint.

### 14.8 Design Handoff & Delivery
- Figma file per app with a "Screens" page, "Components" page, and a token page matching Section 13.2. Tokens exported to JSON via Figma Tokens plugin and committed by PR.
- Component parity checklist in every UI PR: default, pressed, disabled, loading, error, empty, dark-text contrast.
- Build pipelines: Android AAB + iOS archive per release track (`internal`, `staging`, `beta`); version from commit; staged rollout 10% → 50% → 100% for pilot driver app first.
- Crash/error reporting: Sentry (both apps + admin) with release health; alerts on crash-free sessions < 99.5%.
- Feature flags for Phase 2 items (scheduled booking, split fare if delayed) read from server `/config`.

### 14.9 Dependency & Version Matrix

| Package | Version line | Used in |
|---------|--------------|---------|
| React Native | 0.76.x | rider, driver |
| React | 18.3.x | admin, shared with RN |
| TypeScript | 5.6.x (strict) | all |
| React Navigation | 7.x | rider, driver |
| TanStack Query | 5.x | all apps |
| TanStack Table | 8.x | admin |
| Zustand | 5.x | rider, driver |
| react-hook-form + zod | 7.x / 3.x | all apps |
| react-native-maps | 1.18.x (Google provider) | rider, driver |
| react-native-keychain | 9.x | rider, driver |
| react-native-mmkv | 3.x | non-sensitive cache only |
| Notifee + @react-native-firebase/messaging | 9.x / 23.x | rider, driver |
| Tailwind CSS + Radix UI + Recharts | 3.x / 1.x / 2.x | admin |
| Sentry | current | all apps |
| Jest + RNTL, Vitest, Maestro, Playwright | current | test suites |

All versions are locked by a single pnpm workspace lockfile. Dependency update runs monthly; security patches within 7 days.

### 14.10 Navigation Contracts (Rider)

```ts
export type RiderStackParamList = {
  Tabs: undefined;
  AddressPicker: { target: 'pickup' | 'dropoff'; initial?: { lat: number; lng: number } };
  CategorySelect: { pickupId: string; dropoffId: string };
  VehicleSelect: { pickupId: string; dropoffId: string; categoryId: string };
  FareEstimate: { estimateId: string };
  Searching: { bookingId: string };
  Tracking: { bookingId: string };
  Payment: { bookingId: string };
  Rating: { bookingId: string };
};
```

Rules: route params hold only ids and serializable values. A screen reads data from TanStack Query by id, so a deep link and a push notification open the same screen safely. Client-side back navigation is blocked on `Searching`, `Tracking` and `Payment`; those screens use their own labelled exit actions.

### 14.11 Admin Route Map

| Route | Screen | Role guard |
|-------|--------|-----------|
| `/login` | Email + password + TOTP | public |
| `/dashboard` | KPIs and charts | ADMIN, SUPPORT, OPS |
| `/drivers` | Verification queue | ADMIN, OPS |
| `/drivers/:id` | Driver detail and docs | ADMIN, OPS |
| `/bookings`, `/bookings/:id` | Search and timeline | ADMIN, SUPPORT |
| `/disputes`, `/disputes/:id` | Queue and evidence | ADMIN, SUPPORT |
| `/refunds` | Manual review + SLA timer | ADMIN |
| `/rate-cards` | Rates and versions | ADMIN |
| `/config` | Config forms | ADMIN |
| `/users` | Lookup and suspend | ADMIN |

Every route is a lazy chunk. Filters and pagination live in the URL. Idle timeout 30 min, then re-auth.

### 14.12 Reconnect & Offline State Machine

```mermaid
stateDiagram-v2
    [*] --> CONNECTING
    CONNECTING --> AUTHENTICATED: socket open + auth ok
    CONNECTING --> RETRY_WAIT: fail
    AUTHENTICATED --> SUBSCRIBED: subscribe ack
    SUBSCRIBED --> SUBSCRIBED: events + ping every 25 s
    SUBSCRIBED --> RECONNECTING: close or heartbeat miss
    AUTHENTICATED --> CONNECTING: token expired, refresh first
    RETRY_WAIT --> CONNECTING: backoff 1..30 s + jitter
    RECONNECTING --> CONNECTING: immediate
    SUBSCRIBED --> POLLING: 2 failed reconnects
    POLLING --> CONNECTING: network back or every 30 s
```

- On every `SUBSCRIBED` entry: refetch booking snapshot; WS events then update the cache.
- Driver GPS while offline: MMKV ring buffer, max 500 points or 2 h. Flush FIFO through batch endpoint on reconnect. Drop points older than trip end + 30 min.
- Payment while offline: button disabled with banner "Reconnect to pay".

---

## 15. Implementation Readiness Assessment

### 15.1 Readiness Score: **9.2 / 10** — 🟢 Ready to start implementation

| Dimension | Score | Justification |
|-----------|-------|---------------|
| Requirements clarity | 9.5/10 | All 23 FRs traced to components, data and sprints (Section 8). All 3 gates are closed with edge cases and testable rules (Section 1.4); configurable numbers avoid rework |
| Architecture & stack | 9.2/10 | Components, boundaries, tech choices, event catalog, fallback and degradation rules are defined (Sections 2, 3, 6, 7) |
| Data model & API surface | 9.1/10 | Core DDL with enums, indexes and constraints (4.5), Redis keys, OpenAPI request/response schemas and status codes (5.4), WebSocket message contracts and close codes (5.5) |
| UI/UX specification | 9.0/10 | Tokens, 31 screens with states, wireframes for the 6 highest-risk screens (13.10), component inventory with required states (13.11), copy rules, design gates. Hi-fi Figma is a scheduled Sprint 1 task, not a blocker |
| Frontend architecture | 9.1/10 | Monorepo, dependency matrix, navigation contracts, reconnect/offline state machine, admin route map, state rules, accessibility, performance budgets and test gates (Section 14) |
| Non-functional & security | 9.0/10 | Implementation per PRD target, threat model with controls and verification, data classification, SLO/alerts table, RPO/RTO and restore drill (7.8). Load and pen test remain scheduled in Sprint 12 by design |
| Testability & data | 9.2/10 | Fare fixtures A–D, cancel/refund matrix, dispute SLA, PRD seed data, test levels and CI gates are defined |
| Delivery plan | 9.2/10 | Sprint 0–12 map covers all FRs; blue/green, expand-contract migrations, pilot prep and Sprint 0 exit criteria are listed below |
| **Overall** | **9.2/10** | **Ready for Sprint 0 and Sprint 1–2 foundation work now** |

### 15.2 Go / No-Go Checklist

| Item | Status | Note |
|------|--------|------|
| PRD v1.1 stable with acceptance criteria | ✅ Ready | PRD v1.2 should copy the resolved gate text from 1.4 |
| Clarification gates FR-02, FR-04, FR-05 | ✅ Resolved | Rules, edge cases and config keys fixed in Section 1.4 |
| Architecture and stack selected | ✅ Ready | Section 2 |
| Data model, DDL and Redis keys | ✅ Ready | Sections 4.2–4.5 |
| API, WebSocket contracts and error codes | ✅ Ready | Sections 5.2–5.5; OpenAPI/AsyncAPI files are Sprint 0 outputs from these contracts |
| Design tokens, components and states | ✅ Ready | Sections 13.2, 13.7, 13.11 |
| Screen specs and key wireframes | ✅ Ready | Sections 13.4–13.6, 13.10; Figma hi-fi is gate G1 at end of Sprint 1 |
| Frontend architecture and contracts | ✅ Ready | Sections 14.1–14.12 |
| Security, threat model and SLOs | ✅ Ready | Section 7.8 |
| Test data from PRD Appendix D | ✅ Ready | Seed script in Sprint 1 |

**Readiness blockers: none.** The items below are Sprint 0 execution tasks (not design gaps). Each has an owner and an exit criterion.

| Sprint 0 Task | Owner | Exit criterion |
|---------------|-------|----------------|
| Update PRD to v1.2 with resolved gate text | Product | PRD merged |
| Provision AWS accounts, VPC, Terraform baseline, CI/CD | DevOps | Staging deploys health endpoint via pipeline |
| Write `openapi.yaml`, `asyncapi.yaml`, Prisma schema from Sections 4.5, 5.4, 5.5; generate clients | Backend | Contract tests pass; `packages/api-client` builds |
| Set up Figma library + tokens export (gate G0) | Design | Tokens JSON committed; review signed |
| Start payment merchant application; get sandbox keys | Finance + PM | Sandbox keys in Secrets Manager by end Sprint 2 |
| Start SMS sender / DLT template registration | Ops | Sender approved before pilot; dev/staging test OTP allowed meanwhile |
| Sign hosting region and data residency (default `ap-south-1`) | Product + Legal | ADR merged |
| Write idempotent seed script for PRD Appendix D | Backend | Seed runs clean twice on staging |

### 15.3 Verdict
**Start implementation now.** The TRD has no open design or architecture blocker for Sprint 0 and Sprint 1–2. Start the three long-lead tasks in week 1 (cloud/IaC, payment merchant account, SMS/DLT registration) and close the 8 Sprint 0 exit criteria above. Design gates G0–G4 in Section 13.12 keep UI delivery on schedule without blocking engineering.

---

## 16. Appendix

### A. Config Keys (seed defaults)
```
cancel_free_window_seconds = 300
waiting_grace_minutes = 5
waiting_rate_per_minute = "0.50"
driver_inactivity_minutes = 5
offer_ttl_seconds = 20
match_timeout_seconds = 900
estimate_validity_seconds = 300
reestimate_eta_delta_minutes = 3
reestimate_route_deviation_km = 2
arrival_geofence_meters = 150
max_emergency_contacts = 2
dispute_window_hours = 48
dispute_sla_hours = 48
refund_sla_hours = 48
refund_auto_partial_base_fare_pct = 50
driver_min_rating = 4.0
driver_min_rating_count = 10
tracking_interval_en_route_seconds = 15
tracking_interval_in_transit_seconds = 30
eta_refresh_seconds = 30
```

### B. Error Codes (selected)
`OTP_INVALID`, `OTP_RATE_LIMITED`, `AUTH_TOKEN_EXPIRED`, `ESTIMATE_EXPIRED`, `VEHICLE_TYPE_NOT_ALLOWED`, `CATEGORY_INACTIVE`, `NO_DRIVERS_AVAILABLE`, `INVALID_STATE_TRANSITION`, `BOOKING_NOT_CANCELLABLE`, `OFFER_EXPIRED`, `PAYMENT_FAILED`, `PAYMENT_AMOUNT_MISMATCH`, `DISPUTE_WINDOW_CLOSED`, `DISPUTE_ALREADY_OPEN`, `TRIP_NOT_COMPLETED`, `RATING_EXISTS`, `DRIVER_NOT_VERIFIED`, `SHARE_CONTACT_LIMIT`, `FORBIDDEN`.

### C. Key ADRs
1. Modular monolith with separate WS gateway over microservices (team size, MVP speed).
2. Redis GEO over PostGIS for hot dispatch index (latency), PostGIS retained for persistent geo.
3. HMAC-signed estimate token + Redis TTL for FR-02 validity.
4. Transactional outbox over direct event publish (consistency on commit).
5. Razorpay abstraction for gateway portability.
6. Split `en_route` into `EN_ROUTE_TO_PICKUP` and `IN_TRANSIT` (arrival + loading are real states needed for waiting charge and evidence).
7. React Native for both apps and React web for admin (shared TypeScript, one team).

### D. Glossary (technical)
- **Offer** — a dispatch attempt sent to one driver for a REQUESTED booking, with TTL.
- **Estimate token** — signed payload binding a fare estimate to expiry and route snapshot.
- **Outbox** — DB table written in the same transaction as state change; publisher forwards it to SQS.
- **Hot path** — latency-sensitive request flow (estimate, booking, offer accept, location push).
