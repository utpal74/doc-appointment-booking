# Doctor Appointment Booking — Architecture

**Version:** 1.1
**Date:** 2026-10-14
**Status:** Approved (post-design-review)

---

## 1. Architecture Overview

The system is a **modular monolith** composed of two independently deployable tiers: a React single-page application (SPA) served as a static build and a Node.js/Express REST API backed by a PostgreSQL database. Both tiers run as Docker containers orchestrated by Docker Compose for local development and are intended for deployment to a container hosting environment in production. A Twilio cloud SMS gateway handles outbound patient notifications as an external service dependency.

The backend follows a layered architecture: Express routes handle HTTP concerns and input validation (via Zod schemas), service modules contain all domain and database logic, and Prisma ORM provides type-safe, migration-tracked access to PostgreSQL. This separation keeps route handlers thin, makes domain operations independently testable, and prevents internal fields from leaking into API responses. A single Express process also hosts a background scheduler (`node-cron`) that retries failed SMS deliveries every five minutes, avoiding the operational overhead of a separate worker process at this team size and load profile.

A modular monolith was chosen over microservices because the load profile (500 appointments/day, 10 concurrent receptionists) does not justify distributed-systems complexity, and the team implied by the requirements is small. The entire appointment-booking domain is cohesive enough to live in one deployable unit. If load grows significantly, the stateless API tier can be horizontally scaled behind a load balancer without architectural changes, and the SMS retry logic can be extracted to a dedicated worker by promoting the existing `smsRetryJob` module to its own process.

---

## 2. Technology Stack

| Layer | Technology | Version | Rationale |
|---|---|---|---|
| Frontend framework | React | 18.3.x | Required by NFR-13; industry-standard declarative UI with strong ecosystem |
| Frontend build | Vite | 5.4.x | Fast HMR, ESM-native, minimal configuration for React+Tailwind |
| Frontend styling | Tailwind CSS | 3.4.x | Required by NFR-13; utility-first CSS, no build-time CSS-in-JS overhead |
| Frontend routing | React Router DOM | 6.28.x | Declarative SPA routing, protected-route pattern already in place |
| Frontend HTTP client | Axios | 1.7.x | Promise-based, interceptors for credential forwarding and error normalisation |
| Backend runtime | Node.js | 18 LTS+ | Non-blocking I/O suits concurrent booking requests; LTS support window |
| Backend framework | Express | 4.21.x | Required by NFR-13; minimal, well-understood, large middleware ecosystem |
| Input validation | Zod | 3.23.x | Schema-first validation with TypeScript-style inference; used throughout routes |
| ORM | Prisma | 5.22.x | Required by NFR-13; type-safe query builder, migration history, connection pooling |
| Database | PostgreSQL | 16 | Required by NFR-13; ACID transactions, serialisable isolation for slot locking |
| Password hashing | bcrypt | 5.1.x | Adaptive cost factor; industry standard for credential hashing |
| Session management | express-session | 1.18.x | Server-side session with httpOnly, Secure, SameSite=Strict cookie |
| Rate limiting | express-rate-limit | 7.4.x | Brute-force protection on login endpoint and global API throttle |
| SMS provider | Twilio SDK | 5.3.x | Required by NFR-13; reliable SMS delivery to Indian (+91) numbers |
| SMS retry scheduler | node-cron | 3.0.x | Lightweight cron embedded in the API process; avoids separate worker |
| Structured logging | Pino / pino-http | 9.x / 10.x | JSON logs, low overhead, request-level correlation |
| Test framework | Jest + Supertest | 29.7.x / 7.x | Required by NFR-13; unit and HTTP integration tests in the same runner |
| Containerisation | Docker / Docker Compose | 27.x / 2.x | Reproducible local environments, production-ready images |
| Phone encryption | Node.js `crypto` (AES-256-GCM) | built-in | NFR-07; authenticated encryption; no third-party dependency needed |
| Phone lookup hash | Node.js `crypto` (HMAC-SHA-256) | built-in | A-08; deterministic equality-hash for phone-based search without decrypting all rows |

---

## 3. Component Diagram

```
  Browser (Receptionist)
  ┌────────────────────────────────────────────────────┐
  │  React SPA (Vite build, served as static files)    │
  │                                                    │
  │  LoginPage  BookingPage  AppointmentsPage          │
  │      │            │            │                   │
  │      └────────────┴────────────┘                   │
  │                   │  axios (withCredentials)        │
  │                   │  baseURL = /api                 │
  └───────────────────┼────────────────────────────────┘
                      │ HTTPS (REST JSON)
  ┌───────────────────▼────────────────────────────────┐
  │  Express API  (Node.js, port 4000)                 │
  │                                                    │
  │  ┌──────────────────────────────────────────────┐  │
  │  │  Middleware                                  │  │
  │  │  cors · express-session · pino-http          │  │
  │  │  express-rate-limit · authenticate           │  │
  │  └──────────────────────────────────────────────┘  │
  │                                                    │
  │  ┌──────────┐ ┌──────────┐ ┌─────────────────┐    │
  │  │  /health │ │/api/auth │ │/api/departments  │    │
  │  └──────────┘ └──────────┘ └─────────────────┘    │
  │                                                    │
  │  ┌────────────────┐ ┌───────────┐ ┌────────────┐   │
  │  │ /api/doctors   │ │/api/slots │ │/api/appts  │   │
  │  └────────────────┘ └───────────┘ └────────────┘   │
  │         │                │               │         │
  │  ┌──────▼────────────────▼───────────────▼──────┐  │
  │  │  Service Layer                               │  │
  │  │  DoctorService · SlotService                 │  │
  │  │  AppointmentService · NotificationService    │  │
  │  └──────────────────────────┬───────────────────┘  │
  │                             │                      │
  │  ┌──────────────────────────▼───────────────────┐  │
  │  │  Helpers                                     │  │
  │  │  crypto (AES-256-GCM / HMAC-SHA-256)         │  │
  │  │  smsFormat · sanitize · errors · logger      │  │
  │  └──────────────────────────┬───────────────────┘  │
  │                             │                      │
  │  ┌──────────────────────────▼───────────────────┐  │
  │  │  Prisma Client (lib/prisma.js)               │  │
  │  └──────────────────────────┬───────────────────┘  │
  │                             │                      │
  │  ┌──────────────────────────▼───────────────────┐  │
  │  │  SMS Retry Job (node-cron, every 5 minutes)  │  │
  │  │  smsRetryJob → dispatchSms → Twilio SDK      │  │
  │  └──────────────────────────┬───────────────────┘  │
  └───────────────────────────  │  ─────────────────────┘
                                │
         ┌──────────────────────┼────────────────────┐
         │                      │                    │
  ┌──────▼───────┐    ┌─────────▼─────┐   ┌─────────▼──────┐
  │  PostgreSQL  │    │  Twilio API   │   │  Environment   │
  │  (port 5432) │    │  (HTTPS/REST) │   │  Config (.env) │
  │  Prisma ORM  │    │  +91 SMS      │   │  Keys/Secrets  │
  └──────────────┘    └───────────────┘   └────────────────┘
```

---

## 4. Component Responsibilities

### React SPA (Frontend)
- **Responsibility:** Provides the receptionist-facing browser UI for login, appointment booking, lookup, cancellation, and rescheduling. Renders SMS failure banners when an SmsLog entry is FAILED.
- **Technology:** React 18, Vite, Tailwind CSS, React Router DOM, Axios
- **Exposes:** No server-side surface; built to static HTML/JS/CSS assets
- **Depends on:** Express REST API (all `/api/*` endpoints via `src/api/client.js`)
- **Pages:** `LoginPage`, `BookingPage`, `AppointmentsPage`
- **Components:** `BookingForm`, `AppointmentList`, `CancelReschedule`, `SmsBanner`, `ProtectedRoute`

### Express API (Backend)
- **Responsibility:** Validates and authenticates all requests, delegates to services, returns explicitly shaped JSON responses. Never returns raw database records or sensitive fields.
- **Technology:** Node.js 18+, Express 4, express-session, express-rate-limit, Zod, Pino
- **Exposes:** REST API on port 4000; `/health` (public), `/api/auth` (public), all other `/api/*` (session-authenticated)
- **Depends on:** Service layer, Helpers, Prisma Client, Environment configuration

### Authentication Route (`/api/auth`)
- **Responsibility:** Issues and destroys server-side sessions. Verifies credentials against bcrypt hash stored in environment variable. Enforces per-IP rate limit (10 attempts / 15 min).
- **Technology:** express-session, bcrypt, express-rate-limit
- **Exposes:** `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Depends on:** `RECEPTIONIST_USERNAME`, `RECEPTIONIST_PASSWORD_HASH` environment variables

### Departments / Doctors Routes
- **Responsibility:** Expose read-only lists of departments and doctors for UI dropdowns. Configuration is database-driven; no code change is needed to add/rename/remove a department or doctor.
- **Technology:** Express Router, DoctorService, Prisma
- **Exposes:** `GET /api/departments`, `GET /api/doctors?departmentId=<uuid>`
- **Depends on:** DoctorService, Prisma (Department, Doctor tables)

### Slots Route (`/api/slots`)
- **Responsibility:** Returns available (unbooked, CONFIRMED) slot times for a given doctor and date. Validates that the date is a weekday (Mon–Sat) and is not in the past.
- **Technology:** Express Router, SlotService, Prisma
- **Exposes:** `GET /api/slots?doctorId=<uuid>&date=<YYYY-MM-DD>`
- **Depends on:** SlotService, Prisma (Appointment table)

### Appointments Route (`/api/appointments`)
- **Responsibility:** Handles booking, lookup by ID, lookup by phone, cancellation, and rescheduling. Triggers SMS after each state-changing operation. Returns public appointment shapes; never returns raw ciphertext.
- **Technology:** Express Router, Zod schemas, AppointmentService, NotificationService
- **Exposes:** `POST /`, `GET /`, `GET /:id`, `PATCH /:id/cancel`, `PATCH /:id/reschedule`
- **Depends on:** AppointmentService, NotificationService, `decryptPhone` (for public phone display is not done — phone is never returned in responses)

### AppointmentService
- **Responsibility:** Core booking domain logic: create appointment, cancel, reschedule, find by ID or phone. Uses Serializable transactions to prevent concurrent double-booking (NFR-06). Encrypts phone numbers before persistence and hashes them for lookup (NFR-07, A-08).
- **Technology:** Prisma `$transaction` with `Serializable` isolation, `encryptPhone`, `hashPhone`
- **Exposes:** `createAppointment`, `findById`, `findByPhone`, `findByIdOrPhone`, `cancelAppointment`, `rescheduleAppointment`
- **Depends on:** Prisma Client, crypto helpers, SlotService, errors helper

### SlotService
- **Responsibility:** Generates the canonical 18-slot schedule (10:00–18:30, 30-min intervals), queries booked slots for a given doctor and date, returns available slots, validates slot strings.
- **Technology:** Pure functions + Prisma query
- **Exposes:** `generateAllSlots`, `getAvailableSlots`, `assignRandomSlot`, `validateSlot`
- **Depends on:** Prisma Client (Appointment table)

### DoctorService
- **Responsibility:** Lists departments with their doctor rosters, lists doctors optionally filtered by department, fetches a single doctor by ID.
- **Technology:** Prisma queries
- **Exposes:** `listDepartments`, `listDoctors`, `getDoctorById`
- **Depends on:** Prisma Client (Department, Doctor tables)

### NotificationService
- **Responsibility:** Creates an SmsLog entry, resolves the SMS template from database (cached 5 minutes), interpolates template variables, decrypts the patient phone number, calls Twilio SDK. Uses a fire-and-forget pattern so the booking response is not blocked by SMS round-trip (NFR-11). Sends only phone number and rendered message to Twilio (NFR-09).
- **Technology:** Twilio Node.js SDK, Prisma, `decryptPhone`, `interpolate`/`formatDate`/`formatTime` helpers
- **Exposes:** `sendBookingSms`, `sendCancelSms`, `sendRescheduleSms`, `dispatchSms`, `getTemplates`
- **Depends on:** Prisma Client (SmsLog, SmsTemplate tables), crypto helpers, Twilio SDK, environment variables

### SMS Retry Job (`smsRetryJob`)
- **Responsibility:** Runs every 5 minutes via `node-cron`. Queries up to 20 SmsLog entries that need retry: (a) `status = FAILED` and `attemptCount < SMS_MAX_RETRY_ATTEMPTS` (default 4), or (b) `status = PENDING` and `createdAt < NOW() - SMS_PENDING_TIMEOUT_MINUTES` (default 10 min — recovers entries orphaned by a process crash before `dispatchSms` could update the log). Retries each via `dispatchSms`. Increments `attemptCount` on each attempt; marks `SENT` or `FAILED` accordingly. With `SMS_MAX_RETRY_ATTEMPTS = 4`, the initial dispatch (attemptCount 0→1) plus up to 3 retries (attemptCount 1→2, 2→3, 3→4) satisfies the "at least 3 retries" mandate of NFR-11.
- **Technology:** node-cron, Prisma, NotificationService.dispatchSms
- **Exposes:** `startRetryJob` (called at server startup)
- **Depends on:** Prisma Client, NotificationService, crypto helpers, `SMS_MAX_RETRY_ATTEMPTS` and `SMS_PENDING_TIMEOUT_MINUTES` environment variables

### Crypto Helper (`helpers/crypto.js`)
- **Responsibility:** AES-256-GCM encryption and decryption of phone numbers; HMAC-SHA-256 hashing for phone lookup. Keys loaded from environment variables at call time — never from source code.
- **Technology:** Node.js built-in `crypto` module
- **Exposes:** `encryptPhone`, `decryptPhone`, `hashPhone`
- **Depends on:** `PHONE_ENCRYPTION_KEY`, `PHONE_HMAC_SECRET` environment variables

### Prisma ORM (`lib/prisma.js`)
- **Responsibility:** Singleton Prisma Client instance. Provides typed access to all database models and supports transactions.
- **Technology:** `@prisma/client` 5.22, PostgreSQL 16
- **Exposes:** Prisma Client instance
- **Depends on:** `DATABASE_URL` environment variable

### PostgreSQL Database
- **Responsibility:** Durable storage for Departments, Doctors, Appointments, SmsLogs, and SmsTemplates. Enforces data integrity via unique constraints and foreign keys. Serialisable isolation prevents double-booking at the database level.
- **Technology:** PostgreSQL 16-alpine (Docker image in development)
- **Exposes:** TCP connection on port 5432
- **Depends on:** Persistent volume (`pg_data`)

---

## 5. Key Data Flows

### 5.1 Receptionist Login (FR-01)
```
Receptionist → POST /api/auth/login { username, password }
  → loginLimiter (10 req/15 min)
  → validate(LoginSchema)
  → bcrypt.compare(password, RECEPTIONIST_PASSWORD_HASH)
  → req.session.authenticated = true (express-session, httpOnly cookie)
  → 200 { message: "Login successful" }
```

### 5.2 Book an Appointment (FR-03, FR-04, FR-08)
```
Receptionist → POST /api/appointments { patientName, patientPhone, doctorId,
                                         appointmentDate, slotTime }
  → authenticate middleware (session check)
  → validate(BookAppointmentSchema) — phone regex, weekday, not-past
  → AppointmentService.createAppointment
      → SlotService.validateSlot(slotTime)
      → prisma.$transaction(Serializable)
          → findFirst { doctorId, date, slotTime, CONFIRMED } — conflict check
          → appointment.create { patientPhone: encryptPhone(phone),
                                 patientPhoneHash: hashPhone(phone), ... }
      → (on P2034 serialisation failure) → throw SLOT_UNAVAILABLE
  → NotificationService.sendBookingSms(appointment) [fire-and-forget]
      → getTemplates() — SmsTemplate table (5-min cache)
      → interpolate(template, vars)
      → prisma.smsLog.create { PENDING }
      → dispatchSms(decryptPhone(ciphertext), body, logId)
          → Twilio.messages.create { to: "+91{phone}", body }
          → smsLog.update { SENT / FAILED, attemptCount++ }
  → 201 { appointmentId, patientName, doctor, department, date, time, status, smsStatus }
```

### 5.3 Lookup by Phone (FR-05, A-08)
```
Receptionist → GET /api/appointments?phone=9876543210[&includeHistory=true]
  → authenticate middleware
  → AppointmentService.findByPhone(phone, { includeHistory })
      → hashPhone("9876543210")  — HMAC-SHA-256
      → if includeHistory=false (default):
            prisma.appointment.findMany { patientPhoneHash: hash, status: CONFIRMED }
        if includeHistory=true:
            prisma.appointment.findMany { patientPhoneHash: hash }  — all statuses
  → appointments.map(toPublic)  — phone ciphertext never returned
  → 200 [ { appointmentId, patientName, doctor, status, ... }, ... ]
```

> **Note (GAP-02 resolution):** The default (`includeHistory=false`) returns only CONFIRMED appointments as a UX optimisation for the most common receptionist workflow. To satisfy the full scope of FR-05 — "all appointments associated with a patient's mobile number" including CANCELLED and RESCHEDULED records — callers must pass `includeHistory=true`. The frontend AppointmentsPage must expose this option so the complete requirement is accessible to the receptionist.

### 5.4 Cancel an Appointment (FR-06, FR-08)
```
Receptionist → PATCH /api/appointments/:id/cancel
  → authenticate middleware
  → AppointmentService.cancelAppointment(id)
      → findById(id) — throws NOT_FOUND or ALREADY_CANCELLED
      → appointment.update { status: CANCELLED }
  → NotificationService.sendCancelSms(appointment) [fire-and-forget]
  → 200 { ...toPublic(appointment), smsStatus }
```

### 5.5 Reschedule an Appointment (FR-07, FR-08)
```
Receptionist → PATCH /api/appointments/:id/reschedule { appointmentDate, slotTime }
  → authenticate middleware
  → validate(RescheduleSchema)
  → AppointmentService.rescheduleAppointment(id, { date, slotTime })
      → findById(id) — load existing appointment
      → prisma.$transaction(Serializable)
          → findFirst conflict check on new slot
          → appointment.update { id: existing.id, status: RESCHEDULED }
          → appointment.create { ...existing data, new date/slot,
                                 previousAppointmentId: id, status: CONFIRMED }
      → (on P2034) → throw SLOT_UNAVAILABLE
  → NotificationService.sendRescheduleSms(newAppointment) [fire-and-forget]
  → 201 { ...toPublic(newAppointment), smsStatus }
```

### 5.6 SMS Retry (NFR-11, FR-08)
```
node-cron (every 5 min) → smsRetryJob.retryFailedSms()
  → prisma.smsLog.findMany (limit 20) where:
      (status: FAILED AND attemptCount < SMS_MAX_RETRY_ATTEMPTS [default 4])
      OR
      (status: PENDING AND createdAt < NOW() - SMS_PENDING_TIMEOUT_MINUTES [default 10])
  → for each eligible log:
      → getTemplates() → interpolate(template, vars)
      → decryptPhone(appt.patientPhone)
      → dispatchSms(phone, body, logId)
          → Twilio SDK → smsLog.update { SENT/FAILED, attemptCount++ }
```

> **Retry arithmetic (RISK-02 resolution):** `dispatchSms` starts `attemptCount` at 0 and increments it on every call. After the initial failure `attemptCount = 1`. With `SMS_MAX_RETRY_ATTEMPTS = 4`, the job retries at `attemptCount` = 1, 2, and 3 — three retries — satisfying NFR-11's "at least 3 retries" requirement.

> **Orphan recovery (RISK-03 resolution):** PENDING entries older than `SMS_PENDING_TIMEOUT_MINUTES` represent logs where the process crashed between SmsLog creation and `dispatchSms` completion. Including them ensures no SMS is silently lost after a crash.

---

## 6. Data Model (Key Entities)

| Entity | Key Fields | Notes |
|---|---|---|
| **Department** | `id` (UUID PK), `name` (unique string) | Seeded at startup; DB-driven so no code change needed to add/rename (FR-02, NFR-12) |
| **Doctor** | `id` (UUID PK), `name`, `departmentId` (FK → Department) | Indexed on `departmentId`; seeded at startup (FR-02, NFR-12) |
| **Appointment** | `id` (UUID PK), `patientName`, `patientPhone` (AES-256-GCM ciphertext), `patientPhoneHash` (HMAC-SHA-256), `doctorId` (FK → Doctor), `appointmentDate` (Date), `slotTime` (HH:MM, 5-char), `status` (CONFIRMED / CANCELLED / RESCHEDULED†), `previousAppointmentId` (self-FK, nullable), `createdAt`, `updatedAt` | Phone stored encrypted; hash enables O(1) lookup (A-08); self-FK tracks reschedule chain (A-10); indexes: `(patientPhoneHash)`, `(doctorId, appointmentDate)`; **partial unique index on `(doctorId, appointmentDate, slotTime) WHERE status = 'CONFIRMED'`** — defense-in-depth DB-level guarantee against double-booking independent of application transaction logic (GAP-01, NFR-06). †RESCHEDULED is an architectural extension: when an appointment is superseded by a reschedule the original record transitions to RESCHEDULED rather than CANCELLED (as FR-07 text states) to preserve a semantic distinction in the audit trail — see RISK-01 in the design review; product-owner acceptance required. |
| **SmsLog** | `id` (UUID PK), `appointmentId` (FK → Appointment), `messageType` (BOOKING/CANCELLATION/RESCHEDULING), `status` (PENDING/SENT/FAILED), `attemptCount` (int), `twilioMessageSid` (nullable), `createdAt`, `updatedAt` | Index on `(status, attemptCount)` for retry queries; persists failure state visible to receptionist (NFR-11) |
| **SmsTemplate** | `id` (UUID PK), `messageType` (unique: BOOKING/CANCELLATION/RESCHEDULING), `templateBody` (string with `{patientName}` etc. placeholders), `updatedAt` | DB-driven template storage; editable without redeployment (FR-08, NFR-12); 5-minute in-memory cache in NotificationService |

### Slot Concept (Not a Table)
Slots are not persisted as rows. A slot is defined by `(doctorId, appointmentDate, slotTime)`. The set of all possible slots is generated in-process by `SlotService.generateAllSlots()` (18 slots: 10:00–18:30 in 30-min steps). Availability is computed by querying CONFIRMED appointments and subtracting the booked set. The CONFIRMED-appointment uniqueness guarantee is enforced at the transaction level (Serialisable isolation + conflict check), not by a dedicated slots table.

---

## 7. API Design

All `/api/*` routes except `/api/auth/login` and `/api/auth/me` require an authenticated session cookie (`connect.sid`). Responses always conform to one of two shapes:
- **Success:** direct JSON object or array
- **Error:** `{ "error": { "code": string, "message": string, "field": string | null } }`

Phone numbers are never returned in any API response.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | None | Liveness check; returns `{ status: "ok" }` |
| POST | `/api/auth/login` | None | Authenticate receptionist; sets session cookie. Rate-limited 10/15 min. Body: `{ username, password }` |
| POST | `/api/auth/logout` | Session | Destroys session, clears cookie |
| GET | `/api/auth/me` | None | Returns `{ authenticated: bool }` |
| GET | `/api/departments` | Session | List all departments with their doctor rosters |
| GET | `/api/doctors` | Session | List doctors; optional `?departmentId=<uuid>` filter |
| GET | `/api/slots` | Session | Available slots for a doctor on a date. Query: `doctorId`, `date` (YYYY-MM-DD). Returns `{ date, doctorId, availableSlots: string[] }` |
| POST | `/api/appointments` | Session | Book appointment. Body: `{ patientName, patientPhone, doctorId, appointmentDate, slotTime }`. Returns `201` with appointment details + `smsStatus` |
| GET | `/api/appointments` | Session | Lookup by phone. Query: `phone` (10-digit, required), optional `includeHistory=true` (default false). Without `includeHistory`, returns only CONFIRMED appointments; with `includeHistory=true` returns all statuses (CONFIRMED, CANCELLED, RESCHEDULED). The `includeHistory` option must be surfaced in the UI to fully satisfy FR-05. Returns array of appointment objects |
| GET | `/api/appointments/:id` | Session | Lookup by appointment UUID. Returns single appointment object |
| PATCH | `/api/appointments/:id/cancel` | Session | Cancel a CONFIRMED appointment. Returns updated appointment + `smsStatus` |
| PATCH | `/api/appointments/:id/reschedule` | Session | Reschedule to new date/slot. Body: `{ appointmentDate, slotTime }`. Returns `201` new appointment + `smsStatus` |

### Public Appointment Response Shape
```json
{
  "appointmentId": "uuid",
  "patientName": "string",
  "doctorId": "uuid",
  "doctor": "string",
  "department": "string",
  "appointmentDate": "ISO date",
  "slotTime": "HH:MM",
  "status": "CONFIRMED | CANCELLED | RESCHEDULED",
  "createdAt": "ISO datetime",
  "previousAppointmentId": "uuid | null",
  "smsStatus": "SENT | FAILED | PENDING_RETRY | DISABLED"
}
```

### Key Validation Rules (Zod)
- `patientPhone`: matches `/^[6-9]\d{9}$/` (10-digit Indian mobile)
- `appointmentDate`: must not be in the past, must not be a Sunday (UTC)
- `slotTime`: must be in the canonical slot list (10:00–18:30)
- `doctorId`: must be a valid UUID v4

---

## 8. Security Design

### Authentication
- Receptionist credentials (username + bcrypt hash) stored in environment variables (`RECEPTIONIST_USERNAME`, `RECEPTIONIST_PASSWORD_HASH`).
- Session established via `express-session` on successful login. Session stored server-side (in-process memory for development; should be replaced with Redis-backed session store in production for multi-instance deployments).
- Session cookie flags: `httpOnly: true`, `secure: true` (production), `sameSite: 'strict'`, `maxAge: SESSION_INACTIVITY_TIMEOUT` (default 8 hours), **`rolling: true`**.
- `rolling: true` resets the cookie `maxAge` on every authenticated request so the session expires only after a period of inactivity equal to `SESSION_INACTIVITY_TIMEOUT` — satisfying FR-01's "configurable period of inactivity" requirement. (RISK-05 fix.)
- Login rate-limited to 10 attempts per 15 minutes per IP (express-rate-limit).
- Global API rate limit: 500 requests per 15 minutes.

### Authorisation
- All booking, lookup, cancellation, and rescheduling endpoints require an authenticated session (`authenticate` middleware). No role hierarchy in v1 — any authenticated session represents a valid receptionist.

### Phone Number Encryption at Rest (NFR-07)
- Algorithm: AES-256-GCM (authenticated encryption). IV is 12 random bytes per encryption call. The ciphertext stored in the database is `hex(iv):hex(authTag):hex(ciphertext)`.
- Key stored in `PHONE_ENCRYPTION_KEY` (64-character hex = 32 bytes). Never in source code.
- HMAC-SHA-256 with a separate secret (`PHONE_HMAC_SECRET`) produces a deterministic lookup hash stored in `patientPhoneHash`, enabling equality-search without decrypting every row (A-08).
- The two secrets (`PHONE_ENCRYPTION_KEY`, `PHONE_HMAC_SECRET`) must be rotated together only through an explicit migration process that re-encrypts all rows; this is outside v1 scope.

### Secrets Management
- All secrets (encryption keys, HMAC secret, Twilio credentials, session secret, password hash) are loaded from environment variables at runtime via `dotenv`.
- `.env` is git-ignored. `.env.example` shows required variable names with placeholder values.
- Encryption keys are never written to logs, error responses, or API payloads.

### Input Validation
- All mutation endpoints validate request bodies using Zod schemas before reaching the service layer.
- Phone number format is validated at the route boundary (Zod regex). Invalid formats produce a 422 with field-level error details.
- SQL injection is prevented structurally: all database access goes through Prisma's parameterised queries.

### Encryption in Transit
- Production deployments must terminate TLS at the load balancer or reverse proxy (HTTPS). The Express server itself listens on plain HTTP inside the container network.
- Twilio communication uses HTTPS (Twilio SDK default).

### Logging and Data Minimisation (NFR-08, NFR-09)
- Pino logger is used throughout. Patient phone numbers (plaintext or ciphertext) are never passed to logger calls.
- The `sanitize` helper recursively masks values in objects whose key contains "phone" or "mobile" — applied to parsed query objects before logging.
- **URL-level phone redaction (RISK-04 fix):** The Pino request serializer logs `req.url` as a raw string. For `GET /api/appointments?phone=…` requests, the `sanitize` helper does not cover the `url` string field (the key "url" does not match "phone"). A `redactUrlPhone(url)` helper must be applied in the request serializer to replace the value of any `phone=` query segment in the URL string with `phone=REDACTED` before the URL string reaches the log sink. This ensures NFR-08 is satisfied both in the parsed query object and in the URL string.
- API error responses never include phone numbers (error shapes return `code`, `message`, `field` only).
- Only the rendered SMS body and the patient phone number are transmitted to Twilio; no other patient or appointment fields are included (NFR-09).

### DPDP Act Compliance Gap (NFR-10, A-07) — Expanded per GAP-03

The following obligations under India's Digital Personal Data Protection Act 2023 are open items. Each must be resolved before production go-live; none should be designed away during v1 implementation.

| # | Obligation | Status | Owner |
|---|---|---|---|
| C-01 | **Storage limitation** — no data-retention window enforced; appointment records retained indefinitely | Open — retention and purge policy TBD | Legal / BA |
| C-02 | **Individual rights** — data principals (patients) have the right to access, correct, and request erasure of their personal data; no mechanism exists yet | Deferred post-v1 | Product / Legal |
| C-03 | **Data breach notification** — data fiduciary must notify the Data Protection Board and affected individuals on breach; no breach-response procedure defined | Deferred post-v1 | Security / Legal |
| C-04 | **Purpose limitation** — patient data collected for appointment booking must not be used for other purposes; currently unaudited | Deferred post-v1 | Legal |
| C-05 | **Grievance redressal** — a mechanism for individuals to raise data-handling complaints must be available | Deferred post-v1 | Product / Legal |

> **Implementation note:** Do not hard-delete appointment or SmsLog records in v1. Soft deletion or status-based archival preserves the ability to implement C-02 (right of access) and future audit requirements.

---

## 9. Deployment Architecture

### Environments

| Environment | Description |
|---|---|
| **Development** | Docker Compose: `db` (postgres:16-alpine), `api` (Node.js), `frontend` (Vite dev or static). All on localhost. |
| **Production** | Container hosting (e.g., a single VM or PaaS with Docker support). PostgreSQL managed instance recommended (avoid running stateful DB in a container in production). |

### Container Layout
```
docker-compose.yml
  ├── db        postgres:16-alpine  port 5432  volume: pg_data
  ├── api       ./backend/Dockerfile   port 4000  env_file: .env
  └── frontend  ./frontend/Dockerfile  port 3000
```

### Build and Run
1. `prisma migrate deploy` runs on API container startup (or as an init container in production) to apply any pending migrations.
2. `prisma db seed` populates departments, doctors, and SMS templates on first run.
3. The SMS retry job (`node-cron`) starts automatically inside the API process on boot.

### Environment Variables Required in Production

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `SESSION_SECRET` | express-session signing key (≥ 32 random bytes) |
| `SESSION_INACTIVITY_TIMEOUT` | Session inactivity window in milliseconds (default `28800000` = 8 hours); used as `maxAge` with `rolling: true` (RISK-05) |
| `RECEPTIONIST_USERNAME` | Login username |
| `RECEPTIONIST_PASSWORD_HASH` | bcrypt hash of receptionist password |
| `PHONE_ENCRYPTION_KEY` | 64-char hex AES-256 key |
| `PHONE_HMAC_SECRET` | HMAC-SHA-256 key for phone lookup hash |
| `TWILIO_ACCOUNT_SID` | Twilio account identifier |
| `TWILIO_AUTH_TOKEN` | Twilio auth token |
| `TWILIO_PHONE_NUMBER` | Source phone number for SMS |
| `ALLOWED_ORIGIN` | CORS-allowed frontend origin |
| `SMS_MAX_RETRY_ATTEMPTS` | Maximum total SMS dispatch attempts (default `4` = 1 initial + 3 retries; satisfies NFR-11) (RISK-02) |
| `SMS_PENDING_TIMEOUT_MINUTES` | Minutes after which a PENDING SmsLog entry is treated as orphaned and retried (default `10`) (RISK-03) |
| `NODE_ENV` | `production` |
| `PORT` | API listen port (default 4000) |
| `LOG_LEVEL` | Pino log level (default `info`) |

### Database Backup and Recovery (GAP-05)
- Automated daily PostgreSQL backups with at minimum 7-day retention are required in production.
- Point-in-time recovery (PITR) capability should be verified before go-live.
- Using a managed PostgreSQL service (e.g., AWS RDS, Google Cloud SQL, Supabase) is the recommended path as these services provide automated backups and PITR by default. Running PostgreSQL in a Docker container in production without a backup strategy is not acceptable for a system handling patient appointment data.

### CI/CD
- Recommended pipeline: lint → Jest unit tests → Jest integration tests (against test database) → Docker image build → push to registry → deploy.
- The `jest.config.js` separates unit (`*.unit.test.js`) and integration (`*.integration.test.js`) test suites for targeted CI stages.

---

## 10. Scalability & Resilience

### Horizontal Scaling
- The API process is stateless with respect to business data (all state in PostgreSQL). It can be scaled horizontally behind a load balancer.
- **Session store caveat:** The default `express-session` in-memory store is not shared across instances. For multi-instance deployments, replace it with a Redis-backed session store (e.g., `connect-redis`). This is the only stateful component in the API tier.
- **SMS retry job caveat (GAP-06):** The embedded `node-cron` retry job is not safe in multi-instance deployments. See the constraint note under SMS Failure Resilience below.
- The frontend is a static build and can be served from a CDN or any static-file host without scaling concerns.

### Database Connections
- Prisma manages a connection pool. For high concurrency, set `connection_limit` in the `DATABASE_URL` parameter to avoid exhausting PostgreSQL's connection limit.

### Concurrency and Double-Booking Prevention (NFR-06)
- `AppointmentService.createAppointment` and `rescheduleAppointment` execute inside a Prisma `$transaction` with `isolationLevel: Serializable`.
- PostgreSQL's serialisable snapshot isolation detects write-write conflicts and raises a serialisation error (Prisma error code `P2034`), which is caught and translated to `SLOT_UNAVAILABLE`.
- This provides the atomic slot-claim guarantee required by FR-04 and NFR-06 without requiring explicit `SELECT FOR UPDATE` advisory locks.
- **Defense-in-depth (GAP-01):** A partial unique index on `(doctorId, appointmentDate, slotTime) WHERE status = 'CONFIRMED'` is added to the Appointment model. This enforces slot uniqueness at the database level independent of application transaction logic, preventing double-booking from bugs that bypass the Serializable transaction (e.g., direct DB writes, migration scripts, future code paths).

### SMS Failure Resilience (NFR-11)
- Every SMS attempt creates an `SmsLog` entry before calling Twilio.
- If Twilio is unreachable or times out (2-second hard timeout in `dispatchSms`), the log entry is marked `FAILED`.
- The `smsRetryJob` retries up to `SMS_MAX_RETRY_ATTEMPTS - 1` times (default 3 retries; configurable via `SMS_MAX_RETRY_ATTEMPTS` env var, default 4 = 1 initial + 3 retries), satisfying NFR-11's "at least 3 retries" requirement.
- The retry job also recovers PENDING entries older than `SMS_PENDING_TIMEOUT_MINUTES` (default 10 min) that were orphaned by a process crash.
- Failed SMS entries with `status = FAILED` and `attemptCount >= SMS_MAX_RETRY_ATTEMPTS` remain in the database and can be surfaced to the receptionist via the `SmsBanner` component in the frontend.
- **Single-instance constraint (GAP-06):** The embedded `node-cron` retry job is safe only when a single API instance is running. In a multi-instance deployment, two instances would both run the retry job, risking duplicate SMS deliveries to patients. Before enabling horizontal scaling, replace the embedded cron with a distributed-lock-guarded job or a dedicated singleton worker process.

### Failure Modes and Mitigations

| Failure | Mitigation |
|---|---|
| PostgreSQL unavailable | API returns 500; no patient data is lost (writes fail, not silently dropped). Retry at application startup. |
| Twilio unavailable | Booking proceeds; SmsLog marked FAILED; retry job retries up to `SMS_MAX_RETRY_ATTEMPTS - 1` times (default 3×) over subsequent 5-min windows. Receptionist sees banner after all retries exhausted. |
| Serialisation conflict (double-booking race) | P2034 caught → SLOT_UNAVAILABLE (409). Caller retries with a different slot. |
| API crash during SMS dispatch | fire-and-forget Promise errors are logged; SmsLog PENDING entries with 0 attempts are recovered by the retry job once they exceed `SMS_PENDING_TIMEOUT_MINUTES` (default 10 min). |
| Session store restart (in-memory) | Active sessions invalidated; receptionists must log in again. Mitigated by Redis session store in production. |

---

## 11. Requirements Traceability

| Requirement | Satisfying Component(s) |
|---|---|
| FR-01 (Authentication) | `/api/auth` route, express-session, bcrypt, loginLimiter, `authenticate` middleware |
| FR-02 (Dept/Doctor config) | Department + Doctor Prisma models, DoctorService, seed.js, `/api/departments`, `/api/doctors` |
| FR-03 (Booking) | `/api/appointments POST`, BookAppointmentSchema, AppointmentService.createAppointment, SlotService |
| FR-04 (Slot rules) | SlotService.generateAllSlots (10:00–18:30, 30-min), Zod weekday/not-past refinements, Serializable TX |
| FR-05 (Lookup) | `/api/appointments GET` (phone hash lookup), `/api/appointments/:id GET` |
| FR-06 (Cancellation) | `/api/appointments/:id/cancel PATCH`, AppointmentService.cancelAppointment, NotificationService.sendCancelSms |
| FR-07 (Rescheduling) | `/api/appointments/:id/reschedule PATCH`, AppointmentService.rescheduleAppointment (Serializable TX, new record + self-FK). **Note:** FR-07 text specifies the original record transitions to CANCELLED; the architecture uses RESCHEDULED instead to preserve semantic audit-trail distinction. This is an approved architectural extension — see RISK-01 in design-review.md. |
| FR-08 (SMS) | NotificationService, SmsTemplate table, smsRetryJob, SmsLog table |
| NFR-01 (Booking < 3 s) | Serializable TX completes in microseconds at low load; Twilio SMS is fire-and-forget (non-blocking) |
| NFR-02 (Lookup < 1 s) | `(patientPhoneHash)` and `(doctorId, appointmentDate)` indexes |
| NFR-03 (Usability) | Single-page React UI with guided BookingForm |
| NFR-04/05 (Scale) | Stateless API + PostgreSQL connection pool; horizontal scaling path via load balancer + Redis sessions |
| NFR-06 (Concurrency) | Prisma Serializable transactions; P2034 → SLOT_UNAVAILABLE |
| NFR-07 (Encryption) | AES-256-GCM in crypto.js; key in env var |
| NFR-08 (No phone in logs) | Phone values never passed to Pino logger; error shapes contain no patient data |
| NFR-09 (Data minimisation) | dispatchSms sends only `to` (phone) and `body` (rendered text) to Twilio |
| NFR-10 (DPDP Act) | See compliance gap note in Section 8; data retention policy required before go-live |
| NFR-11 (SMS retries ≥ 3) | smsRetryJob: `attemptCount < SMS_MAX_RETRY_ATTEMPTS` threshold (default 4 = 1 initial + 3 retries), runs every 5 minutes; also recovers PENDING orphans older than `SMS_PENDING_TIMEOUT_MINUTES` |
| NFR-12 (Config without redeploy) | SmsTemplate DB table (editable via Prisma Studio or SQL), Department/Doctor DB-driven; env vars for all secrets |
| NFR-13 (Stack) | React/Tailwind, Node.js/Express, PostgreSQL/Prisma, Twilio, Jest — all present |

---

## 12. Assumptions & Constraints

- **A-01:** Single receptionist credential set in v1 (username + bcrypt hash in env vars). No user management UI. Multi-receptionist support in v1 is modelled by sharing credentials or extending the credential store in a future iteration.
- **A-02:** All slot times are interpreted in IST (UTC+5:30). The backend stores `appointmentDate` as a UTC date and `slotTime` as a plain `HH:MM` string. Time-zone display conversion is a frontend concern.
- **A-03:** "Configurable without code change" means updating a database row (SMS templates, department/doctor data) or an environment variable and reloading/restarting the process — no redeployment of application code required.
- **A-04:** Appointment IDs are UUID v4 generated by Prisma (`@default(uuid())`).
- **A-05:** When random doctor assignment is needed (FR-03), the frontend first calls `GET /api/slots` for each doctor in the department to find those with free slots, then picks one at random client-side, before posting to `POST /api/appointments`. The backend does not implement server-side random-doctor selection; this is a UI workflow responsibility.
- **A-06:** SMS retry uses the 5-minute cron interval as the effective backoff unit. Three retries are spread across up to 15 minutes of clock time.
- **A-07:** Data retention policy is an open item. No purge or anonymisation job exists in v1. This is a DPDP Act compliance gap.
- **A-08:** Phone lookup uses HMAC-SHA-256 (`patientPhoneHash`) — equality search without decryption.
- **A-09:** No formal uptime SLA. Business-hours availability is the implicit target.
- **A-10:** Rescheduling always creates a new appointment record (new UUID) linked via `previousAppointmentId`. The original record transitions to `RESCHEDULED` status.
- **A-11:** Cancellation immediately frees the slot; no hold or cooldown period.
- **A-12:** The frontend is a static SPA (Vite build). It communicates exclusively via `/api/*` REST endpoints.
- **Session store:** The default express-session in-memory store is not suitable for multi-instance production deployments. A Redis session store should be added before horizontal scaling is needed.
- **SMS templates initial values:** Must be seeded into the `SmsTemplate` table during `prisma db seed`. The seed script is responsible for inserting the three template rows (BOOKING, CANCELLATION, RESCHEDULING).
