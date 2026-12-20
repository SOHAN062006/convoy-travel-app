# Convoy — Stage 1 Backend Foundation

Production-oriented Node.js, Express, and PostgreSQL backend for **Convoy**.

> Stage 1 is backend-only (no frontend framework has been assumed yet). `src/App.tsx` contains only a minimal placeholder listing the REST endpoints.

## Stack

- **Runtime**: Node.js + TypeScript (`tsx`)
- **HTTP**: Express 4 (wrapped in `http.createServer(app)` for Stage 2 WebSockets)
- **Database**: PostgreSQL accessed via a lazy `pg.Pool` connection pool + Drizzle ORM
- **Auth**: Email/password (`bcryptjs` + HS256 JWT) with optional Firebase ID token verification via `firebase-admin`
- **Validation**: `zod` strict schemas on every request body and path parameter
- **Security & Ops**: `helmet`, explicit `cors` allowlist, `express-rate-limit` on auth routes, structured JSON request/error logging with secret redaction and `X-Request-Id` correlation

## Project Structure

```
server.ts                           # HTTP server entrypoint + graceful shutdown + Stage 2 WS hook
src/
  db/
    schema.ts                       # Drizzle schema: users, trips, trip_members + indexes
    drizzle.config.ts               # Drizzle Kit config (uses SQL_ADMIN_* in dev)
    index.ts                        # Lazy pg.Pool Object Method (SQL_HOST, SQL_USER, SQL_PASSWORD, SQL_DB_NAME)
    queries/
      users.ts                      # Parameterized user queries + conflict mapping
      trips.ts                      # Transactional trip/membership queries
  lib/
    firebase-admin.ts               # Firebase Admin SDK initializer (static config import)
  server/
    app.ts                          # Express app factory createApp(deps)
    config.ts                       # Env-based config loader
    errors.ts                       # Typed HTTP error hierarchy + PG error code extractor
    logger.ts                       # Structured JSON logger with redaction
    joinCode.ts                     # Unambiguous cryptographic join code generator
    validators.ts                   # Strict Zod schemas
    middleware/
      auth.ts                       # Stateless Bearer JWT + Firebase token verification
      rateLimit.ts                  # Auth endpoint rate limiter
      requestLogger.ts              # X-Request-Id + HTTP request logger
      validate.ts                   # Zod validation middleware
      errorHandler.ts               # Centralized 404 + error middleware
    services/
      authService.ts                # Decoupled signup/login/profile/JWT logic
      tripService.ts                # Decoupled create/join/leave/list/detail logic
    routes/
      asyncHandler.ts               # Express 4 async rejection forwarder
      health.ts                     # GET /api/health
      auth.ts                       # /api/auth/*
      trips.ts                      # /api/trips/*
    realtime/
      index.ts                      # Stage 2 WebSocket seam (attachRealtime, tripRoom, RealtimePublisher)
    tests/
      testHelpers.ts                # In-memory repository fakes + ephemeral server helper
      joinCode.test.ts              # Unit tests for join codes & validation
      auth.test.ts                  # Auth API & security tests
      trips.test.ts                 # Trip lifecycle & error-handling tests
```

## Database Schema

- **`users`**: `id (uuid PK)`, `email (text unique)`, `password_hash (text nullable)`, `firebase_uid (text unique nullable)`, `display_name (text)`, `created_at`, `updated_at`
- **`trips`**: `id (uuid PK)`, `name (text)`, `description (text nullable)`, `join_code (text unique)`, `owner_id (uuid FK -> users.id)`, `status ('active' | 'ended')`, `created_at`, `updated_at`
- **`trip_members`**: `id (uuid PK)`, `trip_id (uuid FK -> trips.id ON DELETE CASCADE)`, `user_id (uuid FK -> users.id ON DELETE CASCADE)`, `role ('owner' | 'member')`, `joined_at`

Indexes:
- `users_email_uidx` (unique B-tree on `users.email`)
- `users_firebase_uid_uidx` (unique B-tree on `users.firebase_uid`)
- `trips_join_code_uidx` (unique B-tree on `trips.join_code`)
- `trips_owner_id_idx` (B-tree on `trips.owner_id`)
- `trip_members_trip_user_uidx` (unique composite B-tree on `(trip_id, user_id)`)
- `trip_members_trip_id_idx` (B-tree on `trip_members.trip_id`)
- `trip_members_user_id_idx` (B-tree on `trip_members.user_id`)

There is **no hardcoded cap** on trip size or number of trips.

## REST API Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/health` | No | Lightweight liveness check (`{ status: "ok" }`) |
| `POST` | `/api/auth/signup` | No (rate-limited) | Create account (`email`, `password`, optional `displayName`), returns `201 { token, user }` |
| `POST` | `/api/auth/login` | No (rate-limited) | Verify credentials, returns `200 { token, user }` |
| `GET` | `/api/auth/me` | Bearer token | Return authenticated user profile |
| `POST` | `/api/trips` | Bearer token | Create a trip (`name`, optional `description`); creator becomes `owner` |
| `GET` | `/api/trips` | Bearer token | List all trips the user belongs to |
| `POST` | `/api/trips/join` | Bearer token | Join an active trip via `{ joinCode }` (case-insensitive) |
| `GET` | `/api/trips/:tripId` | Bearer token (member) | Trip details and full member roster |
| `POST` | `/api/trips/:tripId/leave` | Bearer token (member) | Leave trip (promotes earliest remaining member if owner leaves; ends trip if empty) |

## Local Setup & Run Instructions

### 1. Prerequisites
- Node.js 20+
- PostgreSQL 15+ (local install, Docker, or Cloud SQL)

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Environment
Copy `.env.example` to `.env` and fill in your discrete PostgreSQL connection variables:

```env
SQL_HOST=localhost
SQL_PORT=5432
SQL_USER=convoy_app
SQL_PASSWORD=your_app_password
SQL_DB_NAME=convoy
SQL_ADMIN_USER=postgres
SQL_ADMIN_PASSWORD=your_admin_password

PORT=3000
NODE_ENV=development
JWT_EXPIRES_IN=7d
ALLOWED_ORIGINS=http://localhost:3000
```

Set `JWT_SECRET` (a strong 32+ byte random string) in your runtime environment or secrets manager before deploying to production or running multiple server instances:
```bash
export JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
```
Without `JWT_SECRET`, development uses an ephemeral in-memory secret and logs a startup warning.

### 4. Push the Database Schema
```bash
npx drizzle-kit push --config=src/db/drizzle.config.ts
```

### 5. Start the Server
```bash
npm run dev
```
The server listens on `http://0.0.0.0:3000`.

### 6. Run the Automated Tests
Tests use Node's built-in `node:test` runner via `tsx` and do not require a live database connection:
```bash
npm test
```

## Stage 2: Real-Time Location Sharing (Socket.IO)

### Why Socket.IO?
Convoy uses **Socket.IO** instead of raw `ws` because:
1. Built-in rooms (`trip:<tripId>`) cleanly enforce per-trip broadcast isolation with no custom room registry to leak.
2. Automatic reconnection with backoff and transport fallback keeps connections resilient through rural/highway cellular dead zones.
3. Plug-and-play horizontal scaling via `@socket.io/redis-adapter` lets `io.to(room).emit()` and `io.in(room).fetchSockets()` work across multiple server replicas without rewriting event handlers.
4. Built-in handshake middleware (`io.use`) and acknowledgements keep auth and error responses structured.

### WebSocket Auth & Event Contract

Clients connect to the same host and port (`http://localhost:3000`, path `/socket.io`) passing their Stage 1 JWT or Firebase ID token in `auth.token` (or `Authorization: Bearer <token>`):

```ts
import { io } from 'socket.io-client';
const socket = io('http://localhost:3000', { auth: { token: jwt } });
```

**Client -> Server**
| Event | Payload | Behavior |
|-------|---------|----------|
| `trip:join` | `{ tripId }` | Verifies active trip membership in Postgres, joins `trip:<tripId>`, emits `trip:snapshot`, notifies room via `member:online` |
| `trip:leave_room` | `{ tripId }` | Leaves the room and broadcasts `member:offline` if no other socket for that user remains |
| `location:update` | `{ tripId, lat, lng, timestamp }` | Strictly validated, rate-limited per user/trip (`LOCATION_MIN_INTERVAL_MS`, default `2500ms`), persisted in Postgres, broadcast ONLY to others in `trip:<tripId>` |

**Server -> Client**
| Event | Payload |
|-------|---------|
| `trip:snapshot` | `{ tripId, members: [{ userId, displayName, role, status, location, lastSeenAt }] }` |
| `location:updated` | `{ tripId, userId, displayName, lat, lng, timestamp, status: 'online' }` |
| `member:online` | `{ tripId, userId, displayName, timestamp, status: 'online' }` |
| `member:offline` | `{ tripId, userId, displayName, lastSeenAt, status: 'offline' }` |
| `member:left` | `{ tripId, userId, newOwnerId }` (emitted when a member leaves via REST `POST /api/trips/:tripId/leave`) |
| `trip:ended` | `{ tripId }` |

### Persistence for "Last Seen"
`trip_members` stores:
- `last_lat` (`double precision`, check `-90..90`)
- `last_lng` (`double precision`, check `-180..180`)
- `last_location_at` (`timestamptz`)
- `last_seen_at` (`timestamptz`, updated using server clock on connect, location update, and disconnect)

Because state is persisted in PostgreSQL and live presence is derived from active room sockets, reconnecting clients (even after a full server restart) immediately receive every member's last known location and `lastSeenAt` timestamp.

### Simulating Multiple Clients Locally
1. Start the server: `npm run dev`
2. In another terminal, run the simulator script:
   ```bash
   npm run simulate:convoy
   ```
   This signs up two drivers in the same trip (plus a third driver in a separate trip), emits GPS coordinates, triggers a rate-limit rejection on rapid spam, disconnects one driver to confirm the `member:offline` `lastSeenAt` event, confirms no leakage into the unrelated trip, and reconnects to print the hydrated `trip:snapshot`.

## Stage 3: Live Walkie-Talkie Voice (WebRTC over Socket.IO)

### Architecture
- **Mesh topology**: When a driver toggles **Join Voice**, their client establishes direct `RTCPeerConnection` mesh links to every other voice participant in the same trip.
- **Signaling reuse**: All `offer`, `answer`, and `ice-candidate` messages are exchanged over the existing authenticated Socket.IO connection and strictly scoped to confirmed members of `trip:<tripId>` (routed point-to-point to the target peer's socket).
- **6-person voice cap**: `VOICE_MAX_PARTICIPANTS=6` limits **only** live voice chat connections per trip to keep mesh bandwidth and battery usage practical. Trip membership, location sharing, and future text chat remain uncapped.
- **Push-to-talk client module**: `src/client/voiceClient.ts` exports a framework-agnostic `ConvoyVoiceClient` that keeps the microphone track **muted/disabled by default** (`track.enabled = false`), unmutes only while `startTalking()` is held, and cleanly tears down peer connections on `voice:peer_left` or `leaveVoice()`.

### Voice Signaling & REST Endpoints

| Channel / Event | Payload | Behavior |
|-----------------|---------|----------|
| `GET /api/voice/ice-servers` | Bearer token | Returns configured STUN/TURN ICE servers from env vars (never exposed unauthenticated) |
| `voice:join` (C->S) | `{ tripId }` | Confirms active Postgres membership, enforces 6-person cap (`VOICE_FULL`), returns `{ peers, iceServers, currentCount, limit }` |
| `voice:leave` (C->S) | `{ tripId }` | Frees voice slot and emits `voice:peer_left` to remaining voice peers |
| `voice:signal` (C->S & S->C) | `{ tripId, targetUserId, signal }` | Strict SDP/ICE schema & size validation; point-to-point relay only inside same trip's voice room |
| `voice:ptt` (C->S) | `{ tripId, talking }` | Broadcasts `voice:peer_ptt` speaking indicator to voice peers |
| `voice:peer_joined` (S->C) | `{ tripId, userId, displayName, joinedAt, talking }` | Notifies existing voice peers |
| `voice:peer_left` (S->C) | `{ tripId, userId, reason }` | Sent on leave, disconnect, REST trip leave, trip end, or socket replacement so clients tear down peer connections immediately |

### STUN / TURN Setup (Required for Real-World Networks)
- **Dev default**: If TURN variables are unset, Convoy falls back to Google's public STUN servers (`stun:stun.l.google.com:19302`). This works on the same LAN/Wi-Fi, **not** reliably across different mobile carriers or strict corporate/home NATs.
- **Production requirement**: You **must** configure a real TURN relay server (self-hosted **`coturn`** or a hosted provider like Metered, Twilio NTS, or Cloudflare Calls) before real-world users travel across different networks.
- **Credentials stay in env vars** (never hardcoded):
  ```env
  VOICE_MAX_PARTICIPANTS=6
  STUN_URLS=stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302
  TURN_URLS=turn:your-turn-host:3478,turns:your-turn-host:443
  TURN_USERNAME=your_turn_username
  TURN_CREDENTIAL=your_turn_credential
  ```
- **Free TURN server for local testing**: Sign up for a free test credential at **Open Relay Project (Metered)** (`https://www.metered.ca/tools/openrelay/`) or spin up `coturn` locally with Docker, then paste the issued `TURN_URLS`, `TURN_USERNAME`, and `TURN_CREDENTIAL` into your `.env` file and restart `npm run dev`.

### Simulating Voice Signaling Locally
1. Start the server: `npm run dev`
2. Run the voice simulator in a second terminal:
   ```bash
   npm run simulate:voice
   ```
   This connects 7 members to the same trip, confirms the first 6 join voice and exchange WebRTC offer/ICE signals and push-to-talk events, verifies the 7th gets `VOICE_FULL`, disconnects one peer to trigger `voice:peer_left`, and confirms the 7th immediately claims the freed slot.

## Stage 4: Dead-Zone Detection Data Foundation

> Stage 4 builds **only** the data plumbing (geographic bucketing, heuristic baseline import, and raw abrupt-disconnect logging). Validation/promotion across independent trips and trip-facing dead-zone warnings are intentionally deferred to Stage 5.

### Route Segmentation (Geohash Grid)
- Routes and disconnect coordinates are bucketed into deterministic Base32 **geohash** cells (`src/server/deadzone/geohash.ts`), avoiding raw lat/lng matching so different trips over the same stretch of road land in the exact same row.
- Default precision is `SEGMENT_GEOHASH_PRECISION=6` (~1.2 km × 0.6 km cells, configurable `4..8`).
- `segmentRoute(waypoints, precision, stepMeters)` interpolates between consecutive waypoints so long highway legs never skip intermediate cells.
- Zero-dependency pure TypeScript implementation — no native/WASM bindings required, indexed directly with PostgreSQL B-tree indexes.

### Database Tables & Indexes
- **`route_segments`**: `id (uuid PK)`, `geohash (text unique)`, `precision (int)`, `center_lat`, `center_lng`, `min_lat`, `max_lat`, `min_lng`, `max_lng`, `created_at`
  - `route_segments_geohash_uidx` (unique B-tree on `geohash`)
  - `route_segments_precision_geohash_idx` (composite B-tree on `(precision, geohash)`)
- **`segment_estimates`**: `id (uuid PK)`, `segment_id (uuid FK -> route_segments.id ON DELETE CASCADE)`, `source (text)`, `classification ('estimated_dead_zone' | 'likely_covered' | 'unknown')`, `nearby_tower_count (int)`, `search_radius_meters (int)`, `nearest_tower_distance_meters (double precision nullable)`, `confidence (0..1)`, `is_confirmed (boolean, always false for heuristics)`, `estimated_at`
  - `segment_estimates_segment_source_uidx` (unique composite B-tree on `(segment_id, source)`)
  - `segment_estimates_classification_idx` (B-tree on `classification`)
- **`candidate_dropout_events`**: `id (uuid PK)`, `segment_id (uuid FK -> route_segments.id ON DELETE RESTRICT)`, `geohash (text)`, `trip_id (uuid FK -> trips.id ON DELETE CASCADE)`, `user_id (uuid FK -> users.id ON DELETE CASCADE)`, `lat`, `lng`, `last_location_at`, `disconnect_reason (text)`, `occurred_at`, `validated (boolean, default false)`
  - Indexed on `geohash`, `segment_id`, `trip_id`, `(segment_id, trip_id)` (for Stage 5 independent-trip checks), and `occurred_at`.

### Graceful vs Abrupt Disconnect Logging
When a connected trip member's Socket.IO connection drops:
- **Graceful (NOT logged)**: normal app close (`client namespace disconnect`), server disconnect/shutdown, explicit `trip:leave_room`, REST `POST /api/trips/:tripId/leave`, or sending `trip:graceful_disconnect` (`{ tripId }` or `{}`) before closing.
- **Abrupt (logged)**: `transport close`, `ping timeout`, `transport error`, etc. without a preceding graceful signal — only if the member has a persisted last-known location in `trip_members`.
- Logged rows record `trip_id` (not just `user_id`), `user_id`, `segment_id`, `geohash`, `lat`, `lng`, `last_location_at`, `disconnect_reason`, `occurred_at`, and `validated: false`.

### OpenCelliD Setup & Running the Heuristic Baseline Importer
1. **Get a free OpenCelliD API key**: Register at [https://opencellid.org/](https://opencellid.org/) and copy your access token from the dashboard.
2. **Configure environment variables** in `.env`:
   ```env
   SEGMENT_GEOHASH_PRECISION=6
   OPENCELLID_API_KEY=your_opencellid_api_key
   ```
   The API key is read strictly on the server via `process.env`, never hardcoded, and never included in error messages or logs.
3. **Run the importer against built-in sample data** (no API key required):
   ```bash
   npm run import:baseline -- --sample
   ```
4. **Run the importer against live OpenCelliD data**:
   ```bash
   npm run import:baseline
   ```
   You can also pass a custom JSON array of `[{ "lat": ..., "lng": ... }]` waypoints and optional flags:
   ```bash
   npm run import:baseline -- --route ./my-route.json --precision 6 --radius 5000
   ```
   Re-running the importer for the same corridor is idempotent — segments and estimates are upserted cleanly.
5. **Or trigger via authenticated API**: `POST /api/deadzone/import-baseline` (Bearer token, rate-limited, max 20 waypoints, `searchRadiusMeters` `500..15000`) runs the same server-side importer using `OPENCELLID_API_KEY` from the server environment. Requests are automatically tiled to stay under OpenCelliD's 4 km² per-query limit (`maxTileDegrees = 0.015`, capped at 25 tiles per request to protect your daily quota).

## Stage 5: Dead-Zone Validation & Live Trip Warnings

### Nightly Validation Job (Promotion & Demotion)
- **Independent-trip counting**: Aggregates `COUNT(DISTINCT trip_id)` from `candidate_dropout_events` per segment within `DEADZONE_ROLLING_WINDOW_DAYS` (default `90`). Multiple dropouts from the same trip only count as `1` confirmation.
- **Promotion**: Sets `route_segments.is_confirmed = true` (plus `confirmed_at`, `distinct_trip_count`, `last_dropout_at`) once distinct trip count reaches `CONFIRMATION_THRESHOLD` (default `3`). Heuristic rows in `segment_estimates` stay strictly untouched (`is_confirmed = false`).
- **Demotion**: Demotes a confirmed segment back to `is_confirmed = false` (sets `demoted_at`) when it has seen no new candidate dropout event within `DEADZONE_DEMOTION_WINDOW_DAYS` (default `180`). Between 90 and 180 days, confirmed segments are retained so short lulls don't flap warnings.
- **Scheduling**: Runs automatically in-process every `DEADZONE_VALIDATION_INTERVAL_MS` (default nightly `86400000` ms; set `0` to disable when using external cron). Includes an overlap guard so slow runs never stack, and skips eager startup runs so databases can scale to zero.
- **On-demand / cron execution**:
  ```bash
  npm run validate:deadzones
  ```
  Or call authenticated `POST /api/deadzone/validate` (rate-limited).

### Live Heading Lookahead Warnings
- On each accepted `location:update`, Convoy maintains a bounded 5-ping history buffer per `(userId, tripId)`, computes a smoothed bearing (ignoring stationary GPS drift under `15m`), and projects forward along `DEADZONE_WARNING_LOOKAHEAD_METERS` (default `2500m`).
- Upcoming geohash cells (excluding the cell the vehicle is currently in) are queried via the unique `route_segments_geohash_uidx` index joined with `segment_estimates`.
- Matching segments emit **`deadzone:warning`** strictly to the member's `trip:<tripId>` room (preferring confirmed dead zones over heuristic estimates, nearest first), clearly labeled:
  - `status: 'confirmed_dead_zone'`, `isConfirmed: true` (crowd-validated)
  - `status: 'estimated_dead_zone'`, `isConfirmed: false` (OpenCelliD heuristic; toggle via `DEADZONE_INCLUDE_ESTIMATED_WARNINGS=false` to emit confirmed-only warnings)
- Deduplicated per `(tripId, userId, geohash)` for `DEADZONE_WARNING_COOLDOWN_MS` (default 15 minutes) so approaching drivers aren't spammed on every ping. Wrapped in `try/catch` so a warning lookup error never interrupts live location sharing.
- **Lookup endpoint**: `GET /api/deadzone/segments?geohashes=9q3qk4,9q3qk6` (authenticated, up to 30 geohashes) returns confirmed and estimated dead-zone status for any list of cells.

### Stage 5 Environment Variables
```env
CONFIRMATION_THRESHOLD=3
DEADZONE_ROLLING_WINDOW_DAYS=90
DEADZONE_DEMOTION_WINDOW_DAYS=180
DEADZONE_VALIDATION_INTERVAL_MS=86400000
DEADZONE_WARNING_LOOKAHEAD_METERS=2500
DEADZONE_WARNING_COOLDOWN_MS=900000
DEADZONE_INCLUDE_ESTIMATED_WARNINGS=true
```

## Scaling & Multi-Instance Readiness

- **Stateless auth**: All session/auth state lives in HS256 JWTs (or Firebase ID tokens) and PostgreSQL — zero in-memory session maps.
- **Distributed rate limiting**: `src/server/middleware/rateLimit.ts` uses `express-rate-limit`; when running multiple replicas, plug in `rate-limit-redis` via the `store` option. For global cross-replica location cooldowns, back `LocationRateLimiter` (`src/server/realtime/rateLimiter.ts`) with Redis `SET key 1 PX minIntervalMs NX`.
- **Redis pub/sub adapter hook**: `src/server/realtime/index.ts` accepts an optional `adapter` parameter in `attachRealtime(httpServer, { adapter })` (marked clearly in comments) where `createAdapter(pubClient, subClient)` from `@socket.io/redis-adapter` plugs in with no rewrite of room or event logic. For multi-instance voice rooms, back `VoiceRoomManager` (`src/server/realtime/voiceRoomManager.ts`) with Redis Hashes.
- **No room size cap**: Socket.IO rooms and roster queries impose no hardcoded limit on trip members or concurrent trips (only live voice mesh is capped at 6).

## Frontend Stage 1: Landing Page, Auth & Trip Screens

> **Stack note**: This AI Studio workspace runs **React 19 + Vite + Express** on port `3000` (so the live preview and existing backend container stay intact). Frontend Stage 1 is structured with clean page modules, shared validation helpers, and a History API router ready for **Stage 2's live map** at `/trips/:tripId` without restructuring auth or routing.

### Routes
| Path | Access | Purpose |
|------|--------|---------|
| `/` | Public | Marketing landing page (hero, problem statement, 3 vehicle-agnostic feature highlights, dead-zone explainer, closing CTA) |
| `/signup` | Public | Account creation (`POST /api/auth/signup`) with inline validation; redirects to `/dashboard` (or safe `?next=`) |
| `/login` | Public | Sign-in (`POST /api/auth/login`) with inline validation and password visibility toggle; redirects safely on success |
| `/dashboard` | Authenticated | Active / Past trip list (`GET /api/trips`) with join-code copy action (no live map yet) |
| `/trips/new` | Authenticated | Create a trip (`POST /api/trips`) and display its shareable join code |
| `/trips/join` | Authenticated | Join an active trip via join code (`POST /api/trips/join`) |
| `/trips/:tripId` | Authenticated | Reserved Stage 2 live map route seam — currently shows real trip roster, join code, and leave confirmation |

### Auth Session (`httpOnly` Cookie -> Stage 2 Socket.IO)
- On `/api/auth/signup` and `/api/auth/login`, the server issues an **`HttpOnly; Path=/`** cookie named `convoy_token`:
  - Over **HTTPS / production** (including cross-site preview iframes): `SameSite=None; Secure; Partitioned` (protected by a same-origin/allowlist `Origin` CSRF guard on state-changing cookie requests).
  - Over **plain HTTP localhost**: `SameSite=Lax`.
- The frontend uses `credentials: 'include'` and **never stores JWTs in `localStorage` or `sessionStorage`**.
- `POST /api/auth/logout` clears the cookie (`Max-Age=0`).
- Both REST middleware (`requireAuth`) and Socket.IO handshake auth accept `Authorization: Bearer <token>` first and fall back to the `convoy_token` cookie, so Stage 2 WebSocket connections carry the authenticated session automatically.

### Local Setup Environment Variables
Leave both variables empty when running the UI and Express backend on the same origin (`http://localhost:3000`). Set them when pointing the frontend at a separately hosted backend:

```env
# Vite / React (this workspace)
VITE_API_BASE_URL=http://localhost:3000
VITE_SOCKET_URL=http://localhost:3000

# Ensure the backend allows credentials from your frontend origin:
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:3001
```

If running a standalone **Next.js (App Router)** frontend against this backend, use:
```env
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000
NEXT_PUBLIC_SOCKET_URL=http://localhost:3000
```
and send API requests with `credentials: 'include'` (and Socket.IO with `withCredentials: true`).

## Frontend Stage 2: Active Trip Live Map (Leaflet + OpenStreetMap)

- Opening any active trip from `/dashboard` loads **`/trips/:tripId`**, backed by **Leaflet + OpenStreetMap tiles** (no paid map API key or billing required) styled to match Convoy's dark theme.
- On mount, `useTripSocket` opens a Socket.IO connection reusing the existing `httpOnly` `convoy_token` cookie (`withCredentials: true`), emits `trip:join`, and immediately renders the full `trip:snapshot` of everyone already in the room (not just future updates).
- **Markers** (no fixed cap):
  - **You**: coral/amber (`#FF7A45`) pin
  - **Online members**: soft blue (`#5B8DEF`) pin, updated live on `location:updated`
  - **Disconnected members**: faded dashed pin labeled **`last seen [time ago]`** instead of disappearing
- Clicking **Share my location** uses real browser GPS (`navigator.geolocation.watchPosition`), and desktop users can also **click anywhere on the map** to send a real `location:update` manually.
- The **join code** (with one-click copy) and **Leave trip** action (`POST /api/trips/:tripId/leave`) live on the same screen. Navigating away sends `trip:graceful_disconnect` + `trip:leave_room`, removes every Socket.IO listener, and disconnects cleanly.

### Testing with 2+ Browser Windows
1. **Window A (normal window)**: Sign in, create a trip from `/dashboard`, and open the active trip map (`/trips/:tripId`). Copy the **Join code** shown in the top bar or side panel.
2. **Window B (incognito/private window or second browser profile — so cookies stay separate)**: Sign up or sign in as a second user, go to **Join trip**, paste the join code, and you'll land on the same active trip map.
3. *(Optional)* Open a **Window C** in a third browser profile or separate incognito container using the same join code to test 3+ vehicles at once.
4. **Move pins live**: In Window A and Window B, either click **Share my location** (real GPS) or **click different spots on the map**. Each window updates the other vehicle's pin in real time via Socket.IO.
5. **Verify snapshot hydration**: Refresh Window B — all existing pins (including Window A's) render immediately from `trip:snapshot`.
6. **Verify disconnected `"last seen"` marker**: Close or navigate away in Window B (or take Window B offline in DevTools). In Window A, Window B's marker stays on the map faded/greyed out with a **`last seen [time ago]`** label instead of disappearing.
7. **Verify leave trip**: Click **Leave trip → Confirm leave** in Window B — Window B returns to `/dashboard` and disappears from Window A's map and member list.

## Frontend Stage 3: Walkie-Talkie Voice & Trip Chat UI

- Added to `/trips/:tripId` reusing the existing authenticated Socket.IO connection (`httpOnly` `convoy_token` cookie):
  - **Join voice / Leave voice** (`VoicePanel`): microphone permission is requested **only** when the user taps **Join voice** (never on page load). Starts muted by default.
  - **Push-to-talk**: thumb-friendly **Hold to talk** button supporting mouse press/release, touch (`touchstart`/`touchend`/`touchcancel`), and keyboard (`Space`/`Enter`) while focused. Holding unmutes (`track.enabled = true`); releasing mutes immediately.
  - **Actual audio activity ("who's talking")**: uses Web Audio API `AnalyserNode` RMS volume detection on local (while transmitting) and remote streams with release hysteresis, so holding push-to-talk silently does not falsely light up the talking indicator.
  - **Voice cap state**: displays live occupancy (`0/6 in voice`) and switches to **`Voice full (6/6)`** when the 6-participant WebRTC mesh cap is reached, keeping text chat available as fallback.
  - **Trip-scoped text chat** (`TripChatPanel`): broadcasts `chat:send` → `chat:message` strictly inside `trip:<tripId>`, uncapped and independent of voice.
  - **Cleanup**: leaving voice, leaving the trip, or navigating away stops all microphone tracks, closes every `RTCPeerConnection`, tears down the `AudioContext`/analysers, and unbinds all Socket.IO listeners.

### Testing Voice & Chat with 2+ Windows/Devices (Including Real Audio)
1. **Use two separate devices or browsers** (e.g., phone + laptop, or two laptops with headphones on to avoid feedback). If testing on one laptop, use a normal window + incognito window (separate cookies) and wear headphones so you can tell which audio comes from the remote peer.
2. **Join the same trip** in both windows/devices using the trip's join code. Notice **no microphone prompt** appears on page load.
3. **Verify text chat first**: Send a message in Window A's **Trip chat** panel. Confirm it appears immediately in both Window A and Window B with the sender name and timestamp.
4. **Join voice in both**: Click **Join voice** in Window A and allow the mic prompt; then click **Join voice** in Window B and allow the mic prompt. Confirm the capacity readout updates to `2/6 in voice` and both roster rows show `In voice`.
5. **Verify real audio (not just connection status)**:
   - Hold **Hold to talk** in Window A and **stay silent** for 2 seconds — confirm the **Talking** indicator stays off (volume-gated).
   - Now **speak a short phrase** (or play a soft sound near Window A's mic) while holding **Hold to talk**. Confirm:
     1. Window A's input meter moves and shows `You talking`.
     2. Window B shows Window A's row highlighted as **`Talking now` / `Talking`**.
     3. **You actually hear Window A's voice out of Window B's speakers/headphones.**
   - Release the button in Window A — confirm audio stops immediately and the button returns to `Hold to talk` / `Muted`.
   - Repeat from Window B to confirm two-way audio (and test press/hold with a finger on a phone touchscreen).
6. **Verify mic denial handling**: Block mic permission in one window and click **Join voice**. Confirm a clear inline permission message appears and the map + trip chat still work normally.
7. **Verify cleanup**: Click **Leave voice** (or **Leave trip → Confirm leave**) in Window B — confirm the browser's active-microphone indicator turns off immediately and Window A's voice counter drops back down (`1/6 in voice`).
