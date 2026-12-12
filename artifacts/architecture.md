# Doctor Appointment Booking — Architecture

**Version:** 1.0
**Date:** 2026-10-14
**Status:** Draft

---

## 1. Architecture Overview

The system follows a **two-tier monolithic architecture**: a React single-page application (SPA) served by nginx handles all user interaction, and a single Node.js/Express process provides the REST API and all backend business logic. PostgreSQL, accessed exclusively through Prisma ORM, is the sole persistence store. This straightforward topology is appropriate for a single-clinic, single-branch deployment operated by at most 10 concurrent receptionists (NFR-04); there is no need for microservices decomposition, a message bus, or a separate worker process.

The nginx container serves pre-built static React assets and reverse-proxies all `/api` and `/health` requests to the Express process. Because the SPA and the API share the same origin from the browser's perspective, session cookies are delivered without cross-origin complications and the `sameSite: strict` cookie policy is fully effective. The Express server handles authentication, input validation, domain logic (slot management, appointment lifecycle), phone-number encryption, and SMS dispatch in one cohesive unit.

SMS notifications are delivered to Twilio from within the Express request path using a fire-and-forget strategy with a 2.5-second race timeout to avoid blocking the receptionist's response. A `node-cron` job embedded in the same server process retries FAILED and orphaned PENDING SMS log entries every five minutes, satisfying the minimum three-retry requirement (NFR-12 / FR-19) without requiring a separate worker service.

---

## 2. Technology Stack

| Layer | Technology | Version | Rationale |
|---|---|---|---|
| Frontend framework | React | 18.3 | Mandated by NFR-13; component model maps cleanly to booking workflow forms |
| Frontend styling | Tailwind CSS | 3.4 | Mandated by NFR-13; utility-first approach keeps styling co-located with components |
| Frontend build tool | Vite | 5.4 | Fast HMR in development; produces optimised static bundle for nginx |
| Frontend routing | React Router | 6.28 | Declarative client-side routing with protected-route pattern |
| HTTP client | Axios | 1.7 | Thin wrapper around Fetch with interceptors for uniform error normalisation |
| Frontend server | nginx | alpine | Serves static SPA assets; reverse-proxies /api to Express (no CORS headers needed) |
| Backend runtime | Node.js | 20 LTS | Mandated by NFR-13; non-blocking I/O suits concurrent receptionist sessions |
| Backend framework | Express | 4.21 | Mandated by NFR-13; lightweight, well-understood, sufficient for this scale |
| Input validation | Zod | 3.23 | Schema-first validation co-located with routes; typed, composable, descriptive error messages |
| Session management | express-session | 1.18 | Cookie-based server-side sessions with rolling expiry; no JWT complexity required |
| Password hashing | bcrypt | 5.1 | Industry-standard work-factor hashing for receptionist credential at rest |
| Rate limiting | express-rate-limit | 7.4 | Brute-force protection on login and global API abuse prevention |
| Structured logging | Pino / pino-http | 9.5 / 10.3 | High-performance JSON logging with custom serialisers that redact phone numbers (NFR-07) |
| ORM | Prisma | 5.22 | Mandated by NFR-13; type-safe queries, migration management, schema-as-code |
| Database | PostgreSQL | 16 | Mandated by NFR-13; ACID transactions enforce double-booking prevention (FR-09, A-12) |
| SMS provider | Twilio SDK | 5.3 | Mandated by NFR-13; widely supported in India; wraps REST API with retry-friendly status codes |
| Background scheduler | node-cron | 3.0 | Lightweight cron embedded in the server process for SMS retry job (FR-19) |
| Test runner | Jest | 29.7 | Mandated by NFR-13; covers unit and integration suites under `backend/__tests__/` |
| HTTP test helper | supertest | 7.0 | Integration-level route testing against the Express app without starting a real port |
| Containerisation | Docker / Docker Compose | 3.9 | Reproducible multi-service local environment; same images promoted to production |

---

## 3. Component Diagram

```
  Browser (Receptionist)
         |
         | HTTPS / HTTP
         v
  +------------------+
  |  nginx (port 3000)|
  |  (frontend container)|
  |  - serves /         |  React SPA (static bundle)
  |  - proxy /api  ─────────────────────────────+
  |  - proxy /health ───────────────────────────+
  +------------------+                          |
                                                | HTTP (internal Docker network)
                                                v
                             +----------------------------------+
                             |   Express API  (port 4000)       |
                             |   (api container)                |
                             |                                  |
                             |  Middleware stack:               |
                             |   cors / express-session         |
                             |   pino-http / rate-limit         |
                             |   authenticate (session guard)   |
                             |   validate (Zod schemas)         |
                             |                                  |
                             |  Routes:                         |
                             |   /health                        |
                             |   /api/auth                      |
                             |   /api/departments               |
                             |   /api/doctors                   |
                             |   /api/slots                     |
                             |   /api/appointments              |
                             |                                  |
                             |  Services:                       |
                             |   AppointmentService             |
                             |   SlotService                    |
                             |   DoctorService                  |
                             |   NotificationService            |
                             |                                  |
                             |  Helpers:                        |
                             |   crypto (AES-256-GCM / HMAC)   |
                             |   sanitize / logger              |
                             |   errors / smsFormat             |
                             |                                  |
                             |  Background:                     |
                             |   smsRetryJob (node-cron 5 min) |
                             +--+---------------------------+---+
                                |                           |
              Prisma ORM        |                           |  Twilio SDK
                                v                           v
                    +-----------+--------+     +------------+----------+
                    |  PostgreSQL 16     |     |  Twilio REST API      |
                    |  (db container)    |     |  (external / HTTPS)   |
                    |                   |     |                       |
                    |  Tables:          |     |  Delivers SMS to      |
                    |   Department      |     |  patient mobile       |
                    |   Doctor          |     |  numbers (+91xxxxxxxxxx)|
                    |   Appointment     |     +-----------------------+
                    |   SmsLog          |
                    |   SmsTemplate     |
                    +-------------------+
```

---

## 4. Component Responsibilities

### React SPA (Frontend)
- **Responsibility:** Provides the receptionist-facing browser UI for login, appointment booking, lookup, cancellation, rescheduling, and failed-SMS visibility. Manages client-side routing and authentication context.
- **Technology:** React 18, Tailwind CSS, React Router 6, Axios, Vite (build), nginx (runtime server)
- **Exposes:** Browser-rendered pages at `/`, `/login`, `/appointments`
- **Depends on:** Express API via `/api/*` proxy through nginx; `AuthContext` for session state; shared Axios client (`frontend/src/api/client.js`) for normalised error handling

### nginx (Frontend Container)
- **Responsibility:** Serves pre-built React static assets for all non-API routes (SPA fallback via `try_files`); reverse-proxies `/api` and `/health` paths to the Express API container on the internal Docker network.
- **Technology:** nginx alpine
- **Exposes:** Port 3000 (external), unified origin for browser (eliminates cross-origin cookie issues)
- **Depends on:** Express API container (`api:4000`) for proxy targets; React build output in `/usr/share/nginx/html`

### Express API Server
- **Responsibility:** Handles all HTTP concerns — request parsing, CORS, rate limiting, session management, input validation, routing to services, and response shaping. Boots the SMS retry cron job on startup.
- **Technology:** Node.js 20, Express 4, express-session, express-rate-limit, pino-http, Zod, dotenv
- **Exposes:** REST API on port 4000; `/health` (public); `/api/auth`, `/api/departments`, `/api/doctors`, `/api/slots`, `/api/appointments` (session-guarded except `/api/auth/login` and `/api/auth/me`)
- **Depends on:** AppointmentService, SlotService, DoctorService, NotificationService, Prisma client, crypto helpers

### AppointmentService
- **Responsibility:** Implements the full appointment lifecycle: create (with serialisable transaction to prevent double-booking), find by ID, find by phone hash, cancel (status transition), and reschedule (atomic old-slot free + new-slot reserve with `previousAppointmentId` link).
- **Technology:** Node.js module, Prisma client, crypto helpers
- **Exposes:** `createAppointment`, `findById`, `findByPhone`, `findByIdOrPhone`, `cancelAppointment`, `rescheduleAppointment`
- **Depends on:** SlotService (slot validation), Prisma (database), crypto (encryptPhone, hashPhone), errors helper

### SlotService
- **Responsibility:** Generates the full list of valid 30-minute slots (10:00–18:30), queries confirmed bookings for a given doctor and date to return available slots, and validates that a requested slot is within the allowed range.
- **Technology:** Node.js module, Prisma client
- **Exposes:** `generateAllSlots`, `getAvailableSlots`, `assignRandomSlot`, `validateSlot`
- **Depends on:** Prisma (confirmed appointment lookup)

### DoctorService
- **Responsibility:** Retrieves active departments and filters doctors by department for the booking form drop-downs.
- **Technology:** Node.js module, Prisma client
- **Exposes:** Department list endpoint support via `departments` route; doctor list endpoint support via `doctors` route
- **Depends on:** Prisma (Department, Doctor tables)

### NotificationService
- **Responsibility:** Builds SMS message body by interpolating the appropriate `SmsTemplate` from the database (cached in-memory for 5 minutes), creates a `SmsLog` record, decrypts the patient phone number, and dispatches the SMS to Twilio with a 2-second provider timeout. Returns status via a 2.5-second race (SENT / PENDING_RETRY / FAILED / DISABLED) so the request path is not blocked.
- **Technology:** Node.js module, Twilio SDK, Prisma, crypto (decryptPhone), smsFormat helpers
- **Exposes:** `sendBookingSms`, `sendCancelSms`, `sendRescheduleSms`, `dispatchSms`, `getTemplates`
- **Depends on:** Twilio REST API, Prisma (SmsLog writes, SmsTemplate reads), crypto

### SMS Retry Job (smsRetryJob)
- **Responsibility:** Runs every 5 minutes via node-cron. Queries `SmsLog` for entries with status FAILED and `attemptCount < SMS_MAX_RETRY_ATTEMPTS` (default 4), and for PENDING entries older than `SMS_PENDING_TIMEOUT_MINUTES` (default 10) to recover orphans. Retries up to 20 entries per cycle. Satisfies FR-19 and NFR-12.
- **Technology:** node-cron, Node.js module, Prisma, NotificationService (dispatchSms), crypto
- **Exposes:** `startRetryJob` (called once on server boot), `retryFailedSms` (exported for unit testing)
- **Depends on:** Prisma (SmsLog reads/writes), NotificationService (dispatchSms), crypto (decryptPhone)

### Crypto Helper
- **Responsibility:** Encrypts patient phone numbers using AES-256-GCM (random IV per encryption, with auth tag) before database persistence; decrypts when needed for SMS dispatch. Generates HMAC-SHA256 hash of plain phone for indexed lookups without decryption overhead. Keys sourced exclusively from environment variables.
- **Technology:** Node.js built-in `crypto` module
- **Exposes:** `encryptPhone`, `decryptPhone`, `hashPhone`
- **Depends on:** `PHONE_ENCRYPTION_KEY` and `PHONE_HMAC_SECRET` environment variables

### Sanitize / Logger Helper
- **Responsibility:** Masks any field whose key contains "phone" or "mobile" in structured log output. Redacts `?phone=` query parameter values in request URL logs. Pino logger applies these serialisers to every HTTP request log entry, satisfying NFR-07.
- **Technology:** Node.js module, Pino
- **Exposes:** `sanitize`, `maskPhone`, `redactUrlPhone` (sanitize.js); structured Pino logger instance (logger.js)
- **Depends on:** Pino, pino-http

### PostgreSQL Database
- **Responsibility:** Durable persistence for all entities. Enforces the partial unique index `UX_appt_slot (doctorId, appointmentDate, slotTime) WHERE status = 'CONFIRMED'` as the database-level double-booking guard. Provides ACID guarantees for serialisable transactions.
- **Technology:** PostgreSQL 16, managed via Prisma migrations
- **Exposes:** TCP port 5432 (internal Docker network only)
- **Depends on:** Persistent Docker volume (`pg_data`) for data durability

---

## 5. Key Data Flows

### 5.1 Receptionist Login
1. Receptionist submits username + password in the React LoginPage.
2. Axios POST `/api/auth/login` is rate-limited (10 attempts / 15 min) and validated by Zod `LoginSchema`.
3. Auth route compares username against `RECEPTIONIST_USERNAME` env var and bcrypt-compares password against `RECEPTIONIST_PASSWORD_HASH` env var.
4. On success, `req.session.authenticated = true` is persisted in the session store; `Set-Cookie` header returns `connect.sid` (httpOnly, sameSite strict, secure in production).
5. React `AuthContext` receives `{ message: 'Login successful' }` and redirects to the booking page.

### 5.2 Book an Appointment
1. Receptionist selects department (from `/api/departments`), doctor (from `/api/doctors?departmentId=`), and available slot (from `/api/slots?doctorId=&date=`), then enters patient name and 10-digit mobile number.
2. React BookingForm sends POST `/api/appointments` with session cookie attached.
3. Express validates the body with Zod `BookAppointmentSchema` (phone regex `^[6-9]\d{9}$`, date not past, date not Sunday, slot format HH:MM).
4. `AppointmentService.createAppointment` opens a Serializable transaction: checks for an existing CONFIRMED booking on the same `(doctorId, appointmentDate, slotTime)` tuple; if none found, creates the appointment row with `encryptPhone(patientPhone)` and `hashPhone(patientPhone)`; PostgreSQL's partial unique index also rejects concurrent duplicates (P2034 serialisation failure mapped to SLOT_UNAVAILABLE 409).
5. `NotificationService.sendBookingSms` creates a PENDING `SmsLog` entry, retrieves the BOOKING template from the DB (or 5-minute cache), interpolates variables, decrypts the phone, and calls Twilio within a 2-second timeout. A 2.5-second race returns optimistic status to the route.
6. Route responds 201 with `toPublic(appointment)` plus `smsStatus` field. Patient mobile number is never included in the response.

### 5.3 Lookup Appointment by Phone Number
1. Receptionist enters the patient's 10-digit mobile in the AppointmentsPage and submits.
2. React sends GET `/api/appointments?phone=<number>` with session cookie.
3. `AppointmentService.findByPhone` computes `hashPhone(phone)` and queries `Appointment` by `patientPhoneHash` index (`IX_appt_phone_hash`). No decryption is performed.
4. Results are mapped through `toPublic()` (excludes `patientPhone`, `patientPhoneHash`, raw DB fields) and returned in reverse-chronological order.
5. Phone number in the query URL is redacted by `redactUrlPhone` in the Pino request serialiser before any log is written.

### 5.4 Cancel an Appointment
1. Receptionist enters appointment ID and clicks Cancel.
2. React sends PATCH `/api/appointments/:id/cancel` with session cookie.
3. `AppointmentService.cancelAppointment` fetches the appointment by ID; rejects with 409 if already CANCELLED or RESCHEDULED.
4. Updates `status = CANCELLED`; the `UX_appt_slot` partial unique index (filtered to CONFIRMED) immediately frees the slot for re-booking.
5. `NotificationService.sendCancelSms` fires with the CANCELLATION template.
6. Route responds 200 with updated public record and `smsStatus`.

### 5.5 Reschedule an Appointment
1. Receptionist selects a new date/slot and submits.
2. React sends PATCH `/api/appointments/:id/reschedule` with `{ appointmentDate, slotTime }`.
3. Zod `RescheduleSchema` validates (not past, not Sunday, HH:MM format).
4. `AppointmentService.rescheduleAppointment` opens a Serializable transaction: checks for CONFIRMED conflict on the new slot; marks the old appointment `RESCHEDULED`; creates a new CONFIRMED appointment with `previousAppointmentId` pointing to the old record.
5. `NotificationService.sendRescheduleSms` fires with the RESCHEDULING template.
6. Route responds 201 with the new public appointment record and `smsStatus`.

### 5.6 SMS Retry Cycle
1. `node-cron` triggers `retryFailedSms` every 5 minutes.
2. Prisma queries `SmsLog` for FAILED entries where `attemptCount < SMS_MAX_RETRY_ATTEMPTS` (default 4), and PENDING entries older than `SMS_PENDING_TIMEOUT_MINUTES` (default 10 minutes). Returns up to 20 entries.
3. For each entry, the matching `SmsTemplate` is fetched, the message body is interpolated, `decryptPhone` is called, and `dispatchSms` is invoked.
4. `dispatchSms` increments `attemptCount` on each call; updates `status = SENT` on success or keeps `FAILED`. After `SMS_MAX_RETRY_ATTEMPTS` total attempts the entry stays FAILED and is no longer retried, becoming visible to the receptionist via the `smsStatus` fields in appointment responses (FR-20).

---

## 6. Data Model (Key Entities)

| Entity | Key Fields | Notes |
|---|---|---|
| Department | `id` (UUID PK), `name` (unique) | Seeded via `prisma db seed`; updated via data migration or seed re-run (no code change needed, FR-03) |
| Doctor | `id` (UUID PK), `name`, `departmentId` (FK → Department) | Index on `departmentId`; seeded with initial 6 doctors |
| Appointment | `id` (UUID PK), `patientName`, `patientPhone` (AES-256-GCM ciphertext), `patientPhoneHash` (HMAC-SHA256), `doctorId` (FK → Doctor), `appointmentDate` (Date), `slotTime` (HH:MM), `status` (CONFIRMED / CANCELLED / RESCHEDULED), `previousAppointmentId` (self-ref FK, nullable), `createdAt`, `updatedAt` | Partial unique index `UX_appt_slot (doctorId, appointmentDate, slotTime) WHERE status = CONFIRMED` enforces no double-booking; `IX_appt_phone_hash` enables phone lookup without decryption; `IX_appt_doctor_date` enables slot availability queries |
| SmsLog | `id` (UUID PK), `appointmentId` (FK → Appointment), `messageType` (BOOKING / CANCELLATION / RESCHEDULING), `status` (PENDING / SENT / FAILED), `attemptCount`, `twilioMessageSid` (nullable), `createdAt`, `updatedAt` | Index `IX_sms_retry (status, attemptCount)` used by retry job; one row created per booking event |
| SmsTemplate | `id` (UUID PK), `messageType` (unique), `templateBody` (named placeholders `{patientName}`, `{doctorName}`, `{department}`, `{date}`, `{time}`, `{appointmentId}`) | Seeded via `prisma db seed`; editable in database with no code change or restart (FR-18); 5-minute in-memory cache in NotificationService |

---

## 7. API Design

All protected routes require a valid `connect.sid` session cookie. Unauthenticated requests receive `401 UNAUTHORIZED`. All error responses follow the shape `{ error: { code, message, field } }`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | None | Returns `{ status: "ok" }` for liveness checks |
| POST | `/api/auth/login` | None (rate-limited: 10/15 min) | Authenticates receptionist; sets session cookie on success |
| POST | `/api/auth/logout` | Required | Destroys session and clears session cookie |
| GET | `/api/auth/me` | None | Returns `{ authenticated: true/false }` for SPA boot check |
| GET | `/api/departments` | Required | Returns list of all departments `[{ id, name }]` |
| GET | `/api/doctors?departmentId=` | Required | Returns doctors in a department `[{ id, name, departmentId }]` |
| GET | `/api/slots?doctorId=&date=` | Required | Returns available HH:MM slot strings for a doctor on a date |
| POST | `/api/appointments` | Required | Books an appointment; body: `{ patientName, patientPhone, doctorId, appointmentDate, slotTime }` |
| GET | `/api/appointments?phone=` | Required | Returns appointments for a phone number (lookup by HMAC hash) |
| GET | `/api/appointments/:id` | Required | Returns a single appointment by UUID |
| PATCH | `/api/appointments/:id/cancel` | Required | Cancels a CONFIRMED appointment |
| PATCH | `/api/appointments/:id/reschedule` | Required | Reschedules a CONFIRMED appointment; body: `{ appointmentDate, slotTime }` |

**Public appointment response shape** (from `toPublic()`): `{ appointmentId, patientName, doctorId, doctor, department, appointmentDate, slotTime, status, createdAt, previousAppointmentId }`. The `patientPhone` and `patientPhoneHash` fields are never serialised into responses (NFR-11).

---

## 8. Security Design

- **Authentication:** Session-based via `express-session`. Credentials validated by bcrypt comparison against the `RECEPTIONIST_PASSWORD_HASH` environment variable. Session cookie is `httpOnly`, `sameSite: strict`, and `secure` in production. Rolling expiry resets on every authenticated request; configurable via `SESSION_INACTIVITY_TIMEOUT` (default 8 hours).
- **Authorisation:** All `/api/*` routes except `/api/auth/login` and `/api/auth/me` are guarded by the `authenticate` middleware, which rejects requests without an `authenticated: true` session flag with `401 UNAUTHORIZED`. There is a single receptionist role; no per-resource ACL is required.
- **Brute-force protection:** Login endpoint is rate-limited to 10 attempts per 15-minute window via `express-rate-limit`. A global limiter of 500 requests per 15 minutes applies to all routes.
- **Secrets management:** All credentials and keys (`SESSION_SECRET`, `RECEPTIONIST_PASSWORD_HASH`, `PHONE_ENCRYPTION_KEY`, `PHONE_HMAC_SECRET`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `DATABASE_URL`) are loaded exclusively from environment variables. They are never present in source code, migration SQL, test fixtures, or seed files. `.env.example` documents the required variables without real values (NFR-10).
- **Phone encryption at rest:** `encryptPhone` uses AES-256-GCM with a random 12-byte IV per call, storing `iv:authTag:ciphertext` as a hex-colon string. The auth tag ensures tamper detection on decryption. The key is a 32-byte (64 hex character) value from `PHONE_ENCRYPTION_KEY` (NFR-06, A-05).
- **Phone lookup without decryption:** `hashPhone` generates an HMAC-SHA256 digest using `PHONE_HMAC_SECRET`. The hash is stored alongside the ciphertext and used as the sole lookup index, so plaintext phone numbers are never needed for read operations other than SMS dispatch (NFR-06).
- **Input validation:** All API inputs are validated at the route boundary by Zod schemas before any service layer is invoked. Phone numbers are validated against `^[6-9]\d{9}$` (A-04). Appointment dates are validated as non-past and non-Sunday. Slot times are validated against the complete set of valid HH:MM values.
- **Log redaction:** The Pino `req` serialiser pipes request objects through `sanitize()`, which masks fields whose keys contain "phone" or "mobile". The `redactUrlPhone` helper additionally redacts `?phone=` values from logged URLs. No patient data appears in logs, error messages, or Pino output (NFR-07).
- **Response minimisation:** All appointment route handlers call `toPublic()` to shape responses. Internal fields (`patientPhone`, `patientPhoneHash`) and full Prisma record objects are never returned to the client (NFR-11).
- **Encryption in transit:** In production, the nginx container is expected to terminate TLS (HTTPS) at the ingress, with all browser traffic over HTTPS. Internal Docker network communication between nginx and Express is HTTP (within the private network). Twilio API calls use HTTPS enforced by the Twilio SDK.
- **DPDPA compliance posture:** Phone numbers are stored only in encrypted form; lookup occurs via hash; only the decrypted phone number is transmitted to Twilio (NFR-08, NFR-09). Data retention policy is an open question (A-08) and must be resolved before production launch.

---

## 9. Deployment Architecture

**Environments:**

| Environment | Description |
|---|---|
| Development | `docker-compose up` starts `db` (PostgreSQL), `api` (Express with volume mount for hot-reload via `node --watch`), and `frontend` (nginx serving the React build). `.env` loaded from project root. |
| Production | Same three containers promoted from Docker images. Session store should be migrated from in-memory to a persistent store (e.g., `connect-pg-simple`) before scaling beyond a single API instance. TLS terminated at a load-balancer or reverse proxy in front of nginx. |

**Containerisation:**

| Container | Base Image | Build Notes |
|---|---|---|
| `db` | `postgres:16-alpine` | Official image with named volume `pg_data` for persistence; healthcheck gates API startup |
| `api` | `node:20-alpine` | Runs `prisma migrate deploy && prisma db seed && node src/server.js` on container start |
| `frontend` | `node:20-alpine` (builder) → `nginx:alpine` | Multi-stage build: Vite produces `/dist`; nginx serves static files and proxies `/api` to `api:4000` |

**CI/CD (recommended, not yet implemented):**
- Run `npm test` (Jest) in the `api` build step; fail the build on test failure.
- Build Docker images and push to a container registry on merge to `main`.
- Deploy to production by pulling the new images and running `docker-compose up -d` (or equivalent orchestration).

**Database migrations:**
- Managed by Prisma migrations under `backend/prisma/migrations/`.
- `prisma migrate deploy` is executed automatically on container start.
- Schema changes require a new migration file; existing applied migrations are never edited.

---

## 10. Scalability and Resilience

- **Horizontal scaling approach:** The current in-process session store (`express-session` default) is not shared across multiple API instances. To scale horizontally, replace the session store with a persistent, shared adapter (e.g., `connect-pg-simple` backed by PostgreSQL or a Redis adapter). The PostgreSQL database and the SMS retry logic (which queries the shared `SmsLog` table) are naturally compatible with multiple API instances once sessions are externalised. The nginx container can be load-balanced, or replaced with an upstream load balancer. For the single-clinic, 10-receptionist scale defined in NFR-04, a single API instance is sufficient.
- **Concurrency and double-booking prevention:** The `AppointmentService` uses `Prisma.TransactionIsolationLevel.Serializable` for create and reschedule operations. The PostgreSQL partial unique index `UX_appt_slot` provides a database-level backstop. Prisma error code P2034 (serialisation failure) is caught and remapped to a user-facing 409 SLOT_UNAVAILABLE error (FR-09, A-12).
- **SMS resilience:** NotificationService fires SMS dispatch as a background promise with a 2.5-second race timeout, so provider latency does not block the receptionist's response. FAILED and orphaned PENDING entries are retried every 5 minutes by the embedded cron job for up to `SMS_MAX_RETRY_ATTEMPTS` total attempts (default 4: 1 initial + 3 retries), meeting NFR-12. If Twilio credentials are absent (development), dispatch is skipped with a log warning and status DISABLED; the `SmsLog` row is written so the retry job does not spin needlessly.
- **Failure modes and mitigations:**

| Failure Mode | Impact | Mitigation |
|---|---|---|
| Twilio API unavailable | SMS not delivered | Retry job retries up to 4 total attempts; failed sends visible to receptionist (FR-20) |
| PostgreSQL unavailable | All API operations fail | Docker healthcheck prevents API container start until DB is healthy; persistent volume preserves data |
| Express process crash | API unavailable | Container restart policy (`unless-stopped`); stateless design allows clean restart |
| Concurrent double-booking | Slot conflict | Serializable transaction + partial unique index returns 409 to the losing request |
| Session store lost (in-memory) | All sessions invalidated | Receptionists must log in again; no data loss; mitigated in production by external session store |
| SMS_PENDING orphan (server restart mid-dispatch) | SMS log stuck in PENDING | Retry job recovers PENDING entries older than `SMS_PENDING_TIMEOUT_MINUTES` (default 10 min) |

---

## 11. Requirements Traceability

| Requirement | Component(s) | Notes |
|---|---|---|
| FR-01 (Receptionist Login) | Auth route, authenticate middleware, express-session, bcrypt | Session established on successful bcrypt comparison; configurable rolling timeout |
| FR-02 (Receptionist Logout) | Auth route (`POST /api/auth/logout`) | `req.session.destroy` + cookie clear |
| FR-03 (Configurable dept/doctor list) | Prisma seed, Department/Doctor tables | Upsert-based seed; data update requires no code change or restart (A-02) |
| FR-04 (List departments) | Departments route, Prisma | Returns all Department rows |
| FR-05 (List doctors by department) | Doctors route, Prisma | Filters Doctor by `departmentId` |
| FR-06 (Patient details) | BookAppointmentSchema (Zod), phone regex | `^[6-9]\d{9}$` enforces Indian 10-digit format (A-04) |
| FR-07 (Doctor selection) | BookingForm (frontend), Doctors route | `doctorId` required in booking body; random doctor pre-selected by UI |
| FR-08 (Slot assignment) | SlotService, BookAppointmentSchema | 18 slots/day 10:00–18:30; Sunday rejection in Zod schema; `assignRandomSlot` for UI auto-assign |
| FR-09 (No double-booking) | AppointmentService (Serializable tx), `UX_appt_slot` unique index | P2034 mapped to 409 SLOT_UNAVAILABLE (A-12) |
| FR-10 (Confirm booking) | AppointmentService, appointments route | UUID ID assigned by Prisma; status = CONFIRMED; `toPublic()` returns full details |
| FR-11 (Lookup by ID) | Appointments route `GET /:id`, AppointmentService.findById | 404 if not found |
| FR-12 (Lookup by phone) | Appointments route `GET /?phone=`, AppointmentService.findByPhone | Hash-based lookup; reverse-chronological order; redacted in logs |
| FR-13 (Cancel) | Appointments route `PATCH /:id/cancel`, AppointmentService.cancelAppointment | Rejects already-cancelled; frees slot via CONFIRMED partial index |
| FR-14 (Reschedule) | Appointments route `PATCH /:id/reschedule`, AppointmentService.rescheduleAppointment | Serializable tx; new record with `previousAppointmentId` (A-06) |
| FR-15 / FR-16 / FR-17 (SMS events) | NotificationService, BOOKING / CANCELLATION / RESCHEDULING templates | Fire-and-forget with 2.5s race timeout |
| FR-18 (Configurable SMS templates) | SmsTemplate table, Prisma seed, NotificationService cache | DB rows editable without code change; 5-minute in-memory cache (A-03) |
| FR-19 (SMS retry) | smsRetryJob (node-cron), SmsLog | Every 5 min; up to `SMS_MAX_RETRY_ATTEMPTS` (default 4) total attempts |
| FR-20 (Failed SMS visibility) | SmsLog status, `smsStatus` in API responses, SmsBanner component | FAILED status surfaced via `smsStatus` field in all appointment mutation responses |
| NFR-01 (Booking < 3 s) | Serializable tx on indexed columns, Prisma | Single-table write with hash lookup |
| NFR-02 (Slot lookup < 1 s) | `IX_appt_doctor_date` index, SlotService | Index covers the exact `(doctorId, appointmentDate)` query |
| NFR-03 (< 2 min booking) | React BookingForm with guided step flow | Dropdowns pre-populated from API; slot list auto-fetched |
| NFR-04 (10 concurrent receptionists) | express-session, rate-limiter, PostgreSQL connection pool | Session-per-user model; no shared mutable state in request handlers |
| NFR-05 (500 ops/day) | Standard PostgreSQL write throughput | Well within single-instance capacity |
| NFR-06 (AES-256 phone at rest) | crypto.js, encryptPhone (AES-256-GCM) | Random IV per encryption; auth tag validates integrity |
| NFR-07 (No phone in logs) | sanitize.js, redactUrlPhone, Pino serialisers | All HTTP request logs pipe through `sanitize()`; URL `?phone=` is replaced with REDACTED |
| NFR-08 (Only phone to Twilio) | NotificationService | Only decrypted phone passed to `client.messages.create`; no other patient data transmitted |
| NFR-09 (DPDPA 2023) | Encryption, hash lookup, minimal API responses | Data retention policy open (A-08); must be resolved before production |
| NFR-10 (Secrets in env only) | .env.example, dotenv, server.js boot guard | No credentials in source, migrations, seed, or test fixtures |
| NFR-11 (Minimal API responses) | toPublic() mapper in appointments route | patientPhone and patientPhoneHash excluded from all responses |
| NFR-12 (≥3 retries) | smsRetryJob, SMS_MAX_RETRY_ATTEMPTS=4 | 1 initial attempt + up to 3 retries = 4 total |
| NFR-13 (Technology stack) | All components | React + Tailwind, Node.js + Express, Prisma, PostgreSQL, Twilio, Jest — all present |

---

## 12. Assumptions and Constraints

| Ref | Item |
|---|---|
| A-01 | Receptionist accounts are created outside the application by direct database insert or a future admin panel. No self-registration UI is required for v1. |
| A-02 | "Configurable without a code change" means values stored in the database (seed) or environment variables, readable at runtime. A data migration or env-var update is acceptable; a redeployment is not required for config-only changes. |
| A-03 | SMS templates use `{placeholderName}` syntax resolved at send time. Templates are stored in the `SmsTemplate` DB table and seeded via `prisma db seed`. |
| A-04 | Valid Indian mobile number: matches `^[6-9]\d{9}$`. Numbers outside this pattern are rejected at the route boundary. |
| A-05 | Phone encryption uses a single symmetric AES-256-GCM key from `PHONE_ENCRYPTION_KEY`. Key rotation is out of scope for v1. |
| A-06 | Rescheduling creates a new `CONFIRMED` Appointment row; the old row is set to `RESCHEDULED`. `previousAppointmentId` links the chain for audit lookup. |
| A-07 | Random slot/doctor assignment is uniformly random with no clustering or preference logic. |
| A-08 | **Open:** Data retention and anonymisation period under DPDPA 2023 is undefined. Must be resolved before production deployment. |
| A-09 | **Open:** Search by date range or doctor is not in v1 scope; may be needed for daily operations. |
| A-10 | **Open:** Public-holiday blackout dates beyond Sunday are undefined. Current implementation blocks Sundays only. |
| A-11 | **Open:** Cancelled slot is available immediately for re-booking (no cooling-off period). Clinic may require a cooling-off policy. |
| A-12 | Concurrent double-booking prevention relies on both a Serializable PostgreSQL transaction and the partial unique index `UX_appt_slot`. Application-layer checks alone are not relied upon. |
| C-01 | The session store is in-process memory. This is acceptable for a single API instance (single-clinic, ≤10 concurrent receptionists). Horizontal scaling requires an external session store. |
| C-02 | The SMS retry cron job runs inside the same process as the API. If the process restarts, orphaned PENDING entries are recovered by the next job cycle (within `SMS_PENDING_TIMEOUT_MINUTES`). |
| C-03 | nginx TLS termination is expected for production but is not configured in the provided Dockerfiles or nginx.conf. TLS configuration must be added before production deployment. |
