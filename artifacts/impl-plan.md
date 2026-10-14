# Doctor Appointment Booking — Implementation Plan

**Version:** 1.0
**Date:** 2026-10-14
**Architecture Version:** 1.1 (Approved post-design-review)

---

## Overview

This plan covers the complete implementation of the HealthCare Clinic appointment booking system. The codebase already contains substantial scaffolding; five tasks require targeted work to apply accepted design-review fixes (RISK-02, RISK-03, RISK-04, RISK-05, GAP-02). All other tasks are substantially implemented and require verification against the acceptance criteria below.

**Tasks requiring new implementation work:** TASK-03, TASK-05, TASK-06, TASK-14, TASK-17, and test additions in TASK-19 and TASK-20.

---

## Critical Path

`TASK-01 → TASK-04 → TASK-07 → TASK-08 → TASK-09 → TASK-13 → TASK-14`

This chain represents the longest sequence of strict dependencies from the schema through to a fully operational SMS pipeline. TASK-05 → TASK-06 runs in parallel with TASK-01 → TASK-04 and both chains must converge before TASK-07 can start. Frontend tasks (TASK-15–TASK-18) and test tasks (TASK-19–TASK-20) begin in earnest once TASK-09 through TASK-14 are stable.

---

## Task List

---

### TASK-01 — Database Schema and Initial Migration

- **Layer:** Infrastructure
- **Priority:** P0 (blocker)
- **Depends on:** — (none)
- **Blocked by:** —
- **Description:** Define the Prisma schema with all five models (Department, Doctor, Appointment, SmsLog, SmsTemplate), all required enums (AppointmentStatus, SmsStatus, MessageType), relationships, and supporting indexes. Generate and apply the initial migration SQL. Appointment model must store `patientPhone` as AES-256-GCM ciphertext and `patientPhoneHash` as HMAC-SHA-256 hex for O(1) phone-based lookup without decrypting every row (A-08, NFR-07).
- **Implementation status:** Substantially implemented — `backend/prisma/schema.prisma` and migration `20260923170646_init` exist with all required models, enums, fields, and indexes.
- **Acceptance criteria:**
  - [ ] `prisma migrate deploy` succeeds on a clean PostgreSQL 16 database
  - [ ] All five tables exist with correct column types and constraints
  - [ ] `AppointmentStatus` enum includes CONFIRMED, CANCELLED, RESCHEDULED (DD-01)
  - [ ] `SmsStatus` enum includes PENDING, SENT, FAILED
  - [ ] `MessageType` enum includes BOOKING, CANCELLATION, RESCHEDULING
  - [ ] `Appointment.patientPhone` is `TEXT` (stores ciphertext); `patientPhoneHash` is `TEXT`
  - [ ] Index `IX_appt_phone_hash` on `(patientPhoneHash)` exists
  - [ ] Index `IX_appt_doctor_date` on `(doctorId, appointmentDate)` exists
  - [ ] Index `IX_sms_retry` on `(status, attemptCount)` in SmsLog exists
  - [ ] Foreign keys: Doctor → Department, Appointment → Doctor, Appointment self-FK (previousAppointmentId), SmsLog → Appointment
- **Files likely affected:** `backend/prisma/schema.prisma`, `backend/prisma/migrations/20260923170646_init/migration.sql`
- **Estimated effort:** M (2–4 h)

---

### TASK-02 — Partial Unique Slot Index Migration (Defense-in-Depth)

- **Layer:** Infrastructure
- **Priority:** P0 (blocker)
- **Depends on:** TASK-01
- **Blocked by:** —
- **Description:** Add a PostgreSQL partial unique index `(doctorId, appointmentDate, slotTime) WHERE status = 'CONFIRMED'` to the Appointment table. This provides DB-level double-booking prevention independent of application transaction logic (GAP-01 / NFR-06). Because Prisma does not support partial unique indexes in schema syntax, this must be implemented as a raw SQL migration. The index must be applied via `prisma migrate deploy` in all environments, not only on seed.
- **Implementation status:** Substantially implemented — migration `20260923171805_add_slot_unique_index` exists with the correct `CREATE UNIQUE INDEX IF NOT EXISTS "UX_appt_slot"` statement.
- **Acceptance criteria:**
  - [ ] `prisma migrate deploy` applies the migration without error
  - [ ] `\d "Appointment"` in psql shows `UX_appt_slot` as a unique partial index with predicate `status = 'CONFIRMED'`
  - [ ] Attempting to INSERT two CONFIRMED appointments for the same (doctorId, appointmentDate, slotTime) raises a unique-constraint violation at the DB level, even if attempted outside the application transaction
  - [ ] Inserting a second row with status CANCELLED for the same slot triple succeeds (partial index does not restrict non-CONFIRMED rows)
- **Files likely affected:** `backend/prisma/migrations/20260923171805_add_slot_unique_index/migration.sql`
- **Estimated effort:** S (< 2 h)

---

### TASK-03 — Environment Variable Configuration

- **Layer:** DevOps
- **Priority:** P0 (blocker)
- **Depends on:** — (none)
- **Blocked by:** —
- **Description:** Document all required environment variables in `.env.example`. Three variables accepted by the architecture (RISK-02, RISK-03, RISK-05) are currently absent from the example file and must be added: `SMS_MAX_RETRY_ATTEMPTS` (default 4, satisfies NFR-11), `SMS_PENDING_TIMEOUT_MINUTES` (default 10), and `SESSION_INACTIVITY_TIMEOUT` (default 28800000 ms = 8 hours). This is new work — no code change, only `.env.example` update.
- **Implementation status:** Needs work — `SMS_MAX_RETRY_ATTEMPTS`, `SMS_PENDING_TIMEOUT_MINUTES`, and `SESSION_INACTIVITY_TIMEOUT` are missing from the current `.env.example`.
- **Acceptance criteria:**
  - [ ] `.env.example` contains all variables listed in architecture Section 9 (Environment Variables Required in Production)
  - [ ] `SMS_MAX_RETRY_ATTEMPTS` entry is present with default value `4` and comment explaining "1 initial + 3 retries satisfies NFR-11"
  - [ ] `SMS_PENDING_TIMEOUT_MINUTES` entry is present with default value `10`
  - [ ] `SESSION_INACTIVITY_TIMEOUT` entry is present with default value `28800000` (8 hours in ms) and comment
  - [ ] All existing entries (`DATABASE_URL`, `SESSION_SECRET`, `RECEPTIONIST_USERNAME`, `RECEPTIONIST_PASSWORD_HASH`, `PHONE_ENCRYPTION_KEY`, `PHONE_HMAC_SECRET`, `TWILIO_*`, `ALLOWED_ORIGIN`, `NODE_ENV`, `LOG_LEVEL`, `PORT`) remain unchanged
  - [ ] `.env.example` is committed to source control; `.env` remains git-ignored
- **Files likely affected:** `.env.example`
- **Estimated effort:** S (< 2 h)

---

### TASK-04 — Seed Data — Departments, Doctors, and SMS Templates

- **Layer:** Data
- **Priority:** P0 (blocker)
- **Depends on:** TASK-01
- **Blocked by:** —
- **Description:** Implement `prisma db seed` to populate three departments (Cardiology, General Medicine, Bone Health), six doctors (two per department per FR-02), and three SMS template rows (BOOKING, CANCELLATION, RESCHEDULING) using `upsert` for idempotency. All data must be configurable without code change — operators update the seed script or directly edit database rows (A-03, NFR-12).
- **Implementation status:** Substantially implemented — `backend/prisma/seed.js` exists with all required data and upsert logic.
- **Acceptance criteria:**
  - [ ] `npm run db:seed` completes without error on a freshly migrated database
  - [ ] Re-running `npm run db:seed` on a populated database is idempotent (no duplicates, no errors)
  - [ ] Three departments are seeded: Cardiology, General Medicine, Bone Health
  - [ ] Six doctors are seeded with correct department assignments (Dr. Arjun Mehta and Dr. Nisha Kapoor → Cardiology; Dr. Priya Sharma and Dr. Suresh Iyer → General Medicine; Dr. Rajesh Patel and Dr. Ananya Bose → Bone Health)
  - [ ] Three SmsTemplate rows are seeded with all required placeholder variables: `{patientName}`, `{doctorName}`, `{department}`, `{date}`, `{time}`, `{appointmentId}` (FR-08)
  - [ ] Templates are editable directly in the database without any code change or redeployment (NFR-12)
- **Files likely affected:** `backend/prisma/seed.js`
- **Estimated effort:** M (2–4 h)

---

### TASK-05 — Backend Shared Utilities: Phone Encryption, HMAC Hash, URL Phone Redaction, Logger

- **Layer:** API
- **Priority:** P0 (blocker)
- **Depends on:** — (none)
- **Blocked by:** —
- **Description:** Implement four pure-utility modules. (a) `helpers/crypto.js`: AES-256-GCM `encryptPhone` / `decryptPhone` with per-call random IV stored as `hex(iv):hex(authTag):hex(ciphertext)`, plus HMAC-SHA-256 `hashPhone` for deterministic equality lookup. Keys read from environment variables at call time (NFR-07, A-08). (b) `helpers/sanitize.js`: recursive object sanitizer that masks values whose key contains "phone" or "mobile" (`sanitize`), and a new `redactUrlPhone(url)` function that replaces the value of any `phone=` query segment in a URL string with `phone=REDACTED` (RISK-04 fix, NFR-08). (c) `helpers/logger.js`: Pino logger with a `req` serializer that applies `redactUrlPhone` to `req.url` before logging — this ensures phone numbers are not visible in URL-level log lines for `GET /api/appointments?phone=…` even though the `sanitize` helper masks the parsed query object separately. Both guards must be active (RISK-04 fix). (d) `helpers/errors.js` and `helpers/smsFormat.js`: domain error factory and SMS formatting helpers (`interpolate`, `formatDate`, `formatTime`).
- **Implementation status:** Needs work — `crypto.js`, `errors.js`, and `smsFormat.js` are complete. `sanitize.js` is complete for object masking but is missing `redactUrlPhone`. `logger.js` passes `req.url` raw to `sanitize`; because the key is `"url"` (not `"phone"`), the phone number in `GET /api/appointments?phone=9876543210` is logged unmasked (RISK-04). New work: add `redactUrlPhone(url)` to `sanitize.js` and apply it in the `logger.js` req serializer.
- **Acceptance criteria:**
  - [ ] `encryptPhone` produces `iv:authTag:ciphertext` in three colon-separated hex segments; `decryptPhone` round-trips correctly
  - [ ] Two `encryptPhone` calls on the same plaintext produce different ciphertexts (random IV per call)
  - [ ] Decrypting a tampered ciphertext throws an authentication error
  - [ ] `hashPhone` is deterministic: same input always produces the same 64-character hex string; different inputs produce different hashes
  - [ ] `encryptPhone` and `hashPhone` throw with a descriptive error when `PHONE_ENCRYPTION_KEY` or `PHONE_HMAC_SECRET` are not set
  - [ ] `sanitize({ patientPhone: '9876543210' })` returns `{ patientPhone: '98****10' }` (value masked)
  - [ ] `redactUrlPhone('/api/appointments?phone=9876543210&foo=bar')` returns `'/api/appointments?phone=REDACTED&foo=bar'`
  - [ ] `redactUrlPhone('/api/appointments')` (no phone param) returns the URL unchanged
  - [ ] Pino request log for `GET /api/appointments?phone=9876543210` does NOT contain `9876543210` in the `url` field
  - [ ] Unit tests in `backend/__tests__/unit/crypto.test.js`, `sanitize.test.js` cover all cases above
- **Files likely affected:** `backend/src/helpers/sanitize.js`, `backend/src/helpers/logger.js`, `backend/__tests__/unit/sanitize.test.js`
- **Estimated effort:** M (2–4 h)

---

### TASK-06 — Receptionist Authentication with Inactivity-Based Rolling Sessions

- **Layer:** API
- **Priority:** P0 (blocker)
- **Depends on:** TASK-05
- **Blocked by:** —
- **Description:** Implement the authentication layer: express-session middleware with `rolling: true` so the cookie `maxAge` resets on every authenticated request (inactivity-based expiry, FR-01), `SESSION_INACTIVITY_TIMEOUT` env var controls the window (default 8 hours, RISK-05 fix). Login route verifies `username` against `RECEPTIONIST_USERNAME` and `password` against `RECEPTIONIST_PASSWORD_HASH` using bcrypt. Login is rate-limited to 10 attempts per 15 minutes per IP. `authenticate` middleware rejects requests without a valid session with 401. Cookie flags: `httpOnly: true`, `secure: true` in production, `sameSite: 'strict'`.
- **Implementation status:** Needs work — `routes/auth.js` and `middleware/authenticate.js` are complete. `app.js` is missing `rolling: true` in the session configuration and does not read `SESSION_INACTIVITY_TIMEOUT` from the environment (RISK-05). The session `maxAge` is hardcoded to `8 * 60 * 60 * 1000`. New work: update `app.js` to set `rolling: true` and use `parseInt(process.env.SESSION_INACTIVITY_TIMEOUT) || 8 * 60 * 60 * 1000` as `maxAge`.
- **Acceptance criteria:**
  - [ ] `POST /api/auth/login` with valid credentials returns 200 and sets an `HttpOnly` cookie
  - [ ] `POST /api/auth/login` with wrong credentials returns 401 with `INVALID_CREDENTIALS`
  - [ ] 11 sequential login attempts from the same IP within 15 minutes — the 11th returns 429
  - [ ] `POST /api/auth/logout` destroys the session; subsequent request to a protected route returns 401
  - [ ] `GET /api/auth/me` returns `{ authenticated: true }` when logged in, `{ authenticated: false }` otherwise
  - [ ] Session cookie is set with `SameSite=Strict` and `HttpOnly` flags
  - [ ] `rolling: true` is configured — every authenticated API call resets the cookie expiry to `SESSION_INACTIVITY_TIMEOUT` milliseconds from that point
  - [ ] `SESSION_INACTIVITY_TIMEOUT` environment variable controls the inactivity window; defaults to 8 hours when not set
  - [ ] All protected routes (`/api/departments`, `/api/doctors`, `/api/slots`, `/api/appointments`) return 401 without a valid session
  - [ ] Existing integration tests in `backend/__tests__/integration/auth.test.js` pass
- **Files likely affected:** `backend/src/app.js`, `backend/__tests__/integration/auth.test.js`
- **Estimated effort:** S (< 2 h)

---

### TASK-07 — Department and Doctor Read-Only API Endpoints

- **Layer:** API
- **Priority:** P1 (core)
- **Depends on:** TASK-04, TASK-06
- **Blocked by:** —
- **Description:** Implement `DoctorService` (listDepartments, listDoctors, getDoctorById) and the route handlers for `GET /api/departments` (returns all departments with nested doctor lists) and `GET /api/doctors?departmentId=<uuid>` (returns doctors optionally filtered by department). Both endpoints require an authenticated session. Data is DB-driven; adding/renaming/removing a department or doctor does not require a code change (FR-02, NFR-12).
- **Implementation status:** Substantially implemented — `services/DoctorService.js`, `routes/departments.js`, and `routes/doctors.js` are complete.
- **Acceptance criteria:**
  - [ ] `GET /api/departments` returns an array of objects with `id`, `name`, and `doctors: [{id, name}]`
  - [ ] The response includes Cardiology, General Medicine, and Bone Health each with at least two doctors
  - [ ] `GET /api/doctors?departmentId=<uuid>` returns only doctors in that department; each doctor object includes `department: {id, name}`
  - [ ] `GET /api/doctors` (no filter) returns all six seeded doctors
  - [ ] Unknown `departmentId` (valid UUID format, not in DB) returns an empty array with 200
  - [ ] Both endpoints return 401 without a valid session
  - [ ] Integration tests in `backend/__tests__/integration/doctors.test.js` pass
- **Files likely affected:** `backend/src/services/DoctorService.js`, `backend/src/routes/departments.js`, `backend/src/routes/doctors.js`
- **Estimated effort:** M (2–4 h)

---

### TASK-08 — Slot Availability Endpoint

- **Layer:** API
- **Priority:** P1 (core)
- **Depends on:** TASK-01, TASK-07
- **Blocked by:** —
- **Description:** Implement `SlotService` (generateAllSlots, getAvailableSlots, assignRandomSlot, validateSlot) and `GET /api/slots?doctorId=<uuid>&date=<YYYY-MM-DD>`. The endpoint returns available (not CONFIRMED-booked) slots for the given doctor and date. Validates that date is not a Sunday and is not in the past. Generated slot list: 18 slots 10:00–18:30 in 30-minute increments (FR-04). Availability is computed by querying CONFIRMED appointments for the given (doctorId, appointmentDate) and subtracting the booked set — no Slots table exists; slots are generated in memory.
- **Implementation status:** Substantially implemented — `services/SlotService.js` and `routes/slots.js` are complete.
- **Acceptance criteria:**
  - [ ] `GET /api/slots?doctorId=<uuid>&date=<weekday>` returns `{ date, doctorId, availableSlots: string[] }` with up to 18 slots
  - [ ] A slot string follows `HH:MM` format; valid range is `10:00` through `18:30` inclusive
  - [ ] After booking slot `14:00`, `GET /api/slots` for the same doctor and date no longer includes `14:00`
  - [ ] After cancelling that booking, `14:00` reappears in available slots
  - [ ] Sunday date returns 422 with `INVALID_DATE`
  - [ ] Missing `doctorId` or `date` returns 422 with `MISSING_PARAMS`
  - [ ] Endpoint returns 401 without a valid session
  - [ ] Unit tests in `backend/__tests__/unit/SlotService.test.js` cover `generateAllSlots` (18 slots, correct bounds) and `validateSlot`
  - [ ] Integration tests in `backend/__tests__/integration/slots.test.js` pass
- **Files likely affected:** `backend/src/services/SlotService.js`, `backend/src/routes/slots.js`
- **Estimated effort:** M (2–4 h)

---

### TASK-09 — Appointment Booking Endpoint with Serializable Transaction

- **Layer:** API
- **Priority:** P0 (blocker)
- **Depends on:** TASK-05, TASK-08
- **Blocked by:** —
- **Description:** Implement `AppointmentService.createAppointment` and `POST /api/appointments`. Validates input via `BookAppointmentSchema` (Zod: phone regex `/^[6-9]\d{9}$/`, date not past/not Sunday, slotTime in canonical list, doctorId UUID). Encrypts phone with AES-256-GCM and stores HMAC hash alongside. Runs inside a Prisma `$transaction` at `Serializable` isolation: first checks for an existing CONFIRMED appointment at the same (doctorId, appointmentDate, slotTime); if conflict found, throws `SLOT_UNAVAILABLE`; if none, creates the appointment. Catches Prisma `P2034` serialization error and maps it to `SLOT_UNAVAILABLE` (409). Phone is never returned in any response. Returns 201 with the public appointment shape plus `smsStatus`.
- **Implementation status:** Substantially implemented — `AppointmentService.createAppointment` and the `POST /api/appointments` route are complete.
- **Acceptance criteria:**
  - [ ] `POST /api/appointments` with valid body returns 201 with `{ appointmentId, patientName, doctorId, doctor, department, appointmentDate, slotTime, status: 'CONFIRMED', createdAt, previousAppointmentId: null, smsStatus }`
  - [ ] Response does NOT include `patientPhone` or any phone ciphertext
  - [ ] A second booking for the same (doctorId, appointmentDate, slotTime) returns 409 `SLOT_UNAVAILABLE`
  - [ ] Sunday date returns 422 with `field: 'appointmentDate'`
  - [ ] Invalid phone (not 10-digit Indian mobile) returns 422 with `field: 'patientPhone'`
  - [ ] `patientPhone` stored in DB is AES-256-GCM ciphertext; `patientPhoneHash` is a 64-char HMAC-SHA-256 hex string
  - [ ] Endpoint returns 401 without a valid session
  - [ ] Integration tests in `backend/__tests__/integration/appointments.test.js` cover: happy path (201), slot conflict (409), Sunday date (422), invalid phone (422), unauthenticated (401), correct doctor/department in response
- **Files likely affected:** `backend/src/services/AppointmentService.js`, `backend/src/routes/appointments.js`, `backend/src/schemas/index.js`
- **Estimated effort:** L (4–8 h)

---

### TASK-10 — Appointment Lookup Endpoints (by ID and by Phone with includeHistory)

- **Layer:** API
- **Priority:** P1 (core)
- **Depends on:** TASK-05, TASK-09
- **Blocked by:** —
- **Description:** Implement `AppointmentService.findById`, `AppointmentService.findByPhone`, and the two lookup routes. `GET /api/appointments/:id` returns a single appointment or 404. `GET /api/appointments?phone=<10-digit>` hashes the phone with HMAC-SHA-256 and queries by `patientPhoneHash` — never decrypts every row (A-08). Optional `includeHistory=true` query parameter controls whether non-CONFIRMED appointments are included in phone-based results: default `false` returns CONFIRMED only (UX optimisation); `includeHistory=true` returns all statuses to satisfy full FR-05 scope (GAP-02/DD-07). Phone is never returned in responses.
- **Implementation status:** Substantially implemented — backend `AppointmentService.findById`, `findByPhone` (with `includeHistory` support), and both route handlers are complete. The `includeHistory` parameter is parsed in the route (`includeHistory === 'true'`). Frontend does not yet expose this toggle (see TASK-17).
- **Acceptance criteria:**
  - [ ] `GET /api/appointments/:id` returns the appointment object matching `toPublic` shape or 404 `APPOINTMENT_NOT_FOUND`
  - [ ] `GET /api/appointments?phone=<10-digit>` returns an array of appointment objects (empty array for unknown phone, not 404)
  - [ ] Default phone lookup (`includeHistory` absent or `false`) returns only CONFIRMED appointments
  - [ ] `GET /api/appointments?phone=<10-digit>&includeHistory=true` returns all appointments for that phone regardless of status (CONFIRMED, CANCELLED, RESCHEDULED)
  - [ ] Response objects do NOT include `patientPhone` or any phone ciphertext
  - [ ] Missing `phone` query parameter returns 422 `MISSING_PARAMS`
  - [ ] Both endpoints return 401 without a valid session
  - [ ] Integration tests in `backend/__tests__/integration/appointments.test.js` include a test covering `includeHistory=true` returning CANCELLED/RESCHEDULED appointments in addition to CONFIRMED
- **Files likely affected:** `backend/src/services/AppointmentService.js`, `backend/src/routes/appointments.js`, `backend/__tests__/integration/appointments.test.js`
- **Estimated effort:** M (2–4 h)

---

### TASK-11 — Appointment Cancellation Endpoint

- **Layer:** API
- **Priority:** P1 (core)
- **Depends on:** TASK-10
- **Blocked by:** —
- **Description:** Implement `AppointmentService.cancelAppointment` and `PATCH /api/appointments/:id/cancel`. Loads the appointment by ID; if not found, throws `APPOINTMENT_NOT_FOUND` (404). If the appointment is already CANCELLED or RESCHEDULED, throws `APPOINTMENT_ALREADY_CANCELLED` (409). Updates status to CANCELLED. Triggers `NotificationService.sendCancelSms` as fire-and-forget (FR-06, FR-08). Returns 200 with updated appointment plus `smsStatus`. The previously held slot becomes available immediately for new bookings (A-11, FR-06).
- **Implementation status:** Substantially implemented — `cancelAppointment` and `PATCH /:id/cancel` route are complete.
- **Acceptance criteria:**
  - [ ] `PATCH /api/appointments/:id/cancel` returns 200 with `status: 'CANCELLED'` and `smsStatus`
  - [ ] After cancellation, `GET /api/slots` for the same doctor and date shows the formerly-booked slot as available
  - [ ] Cancelling an already-CANCELLED appointment returns 409 `APPOINTMENT_ALREADY_CANCELLED`
  - [ ] Cancelling a RESCHEDULED appointment returns 409 `APPOINTMENT_ALREADY_CANCELLED` (RESCHEDULED is treated as inactive)
  - [ ] Unknown appointment ID returns 404 `APPOINTMENT_NOT_FOUND`
  - [ ] Endpoint returns 401 without a valid session
  - [ ] Integration tests in `backend/__tests__/integration/appointments.test.js` cover the above cases
- **Files likely affected:** `backend/src/services/AppointmentService.js`, `backend/src/routes/appointments.js`
- **Estimated effort:** M (2–4 h)

---

### TASK-12 — Appointment Rescheduling Endpoint with RESCHEDULED Status

- **Layer:** API
- **Priority:** P1 (core)
- **Depends on:** TASK-08, TASK-10
- **Blocked by:** —
- **Description:** Implement `AppointmentService.rescheduleAppointment` and `PATCH /api/appointments/:id/reschedule`. Validates new date/slotTime via `RescheduleSchema`. Loads existing appointment. Inside a Serializable transaction: checks for a CONFIRMED appointment at the new slot (throws `SLOT_UNAVAILABLE` on conflict); updates the original appointment status to RESCHEDULED (DD-01, architectural extension of FR-07); creates a new appointment with the patient's data, the new slot, and `previousAppointmentId` set to the original appointment ID (A-10). P2034 serialization error is mapped to `SLOT_UNAVAILABLE`. Triggers `sendRescheduleSms` fire-and-forget. Returns 201 with the new appointment's public shape plus `smsStatus`. Phone encryption values (`patientPhone`, `patientPhoneHash`) are carried forward from the original record without re-encryption.
- **Implementation status:** Substantially implemented — `rescheduleAppointment` and `PATCH /:id/reschedule` route are complete with RESCHEDULED status and `previousAppointmentId` back-reference.
- **Acceptance criteria:**
  - [ ] `PATCH /api/appointments/:id/reschedule` with valid body returns 201 with new appointment at the new slot, `status: 'CONFIRMED'`, and `previousAppointmentId` set to the original ID
  - [ ] Original appointment is updated to `status: 'RESCHEDULED'` (verified via `GET /api/appointments/:originalId`)
  - [ ] Old slot is freed (appears in `GET /api/slots` available list)
  - [ ] New slot is consumed (does NOT appear in available slots)
  - [ ] Rescheduling to a slot already booked by another appointment returns 409 `SLOT_UNAVAILABLE`
  - [ ] Response includes correct `smsStatus`
  - [ ] Endpoint returns 401 without a valid session
  - [ ] Integration tests cover: happy path (201, new record, original RESCHEDULED), slot conflict (409), free/consume slot verification, `previousAppointmentId` linkage
- **Files likely affected:** `backend/src/services/AppointmentService.js`, `backend/src/routes/appointments.js`
- **Estimated effort:** M (2–4 h)

---

### TASK-13 — SMS Notification Service (Twilio, DB Templates, Fire-and-Forget)

- **Layer:** API
- **Priority:** P1 (core)
- **Depends on:** TASK-04, TASK-09
- **Blocked by:** —
- **Description:** Implement `NotificationService` with `sendBookingSms`, `sendCancelSms`, `sendRescheduleSms`, `dispatchSms`, and `getTemplates`. Templates are fetched from the SmsTemplate DB table and cached in memory for 5 minutes (NFR-12). Template variables interpolated: `{patientName}`, `{doctorName}`, `{department}`, `{date}`, `{time}`, `{appointmentId}`. `dispatchSms` decrypts the patient phone number, calls Twilio SDK (`to: +91<phone>`, `body: <rendered>`), and updates the SmsLog entry to SENT or FAILED with incremented `attemptCount`. Twilio call is wrapped in a 2-second hard timeout. Only the phone number and rendered body are sent to Twilio (NFR-09). If Twilio is not configured (empty credentials), the log entry is marked FAILED and `'DISABLED'` is returned. The main `send` function creates a PENDING SmsLog entry before dispatching, then fires `dispatchSms` without `await` on the primary call path (fire-and-forget). A short `Promise.race` with a 2.5-second fallback returns `'PENDING_RETRY'` if the dispatch has not completed by then — allowing the booking response to be non-blocking (NFR-01, NFR-11).
- **Implementation status:** Substantially implemented — `NotificationService.js` is complete with templates cache, fire-and-forget dispatch, and all three send functions.
- **Acceptance criteria:**
  - [ ] After booking, `smsStatus` in the response is one of `SENT`, `FAILED`, `PENDING_RETRY`, or `DISABLED`
  - [ ] An SmsLog entry with `status: PENDING` is created before Twilio is called; it is updated to SENT or FAILED after the call
  - [ ] Booking response time is not blocked by Twilio round-trip (fire-and-forget; response returns within 3 s under normal load — NFR-01)
  - [ ] `dispatchSms` sends only `to` (phone number) and `body` (rendered text) to Twilio; no other patient fields (NFR-09)
  - [ ] When Twilio credentials are absent, the SmsLog is marked FAILED and `'DISABLED'` is returned without throwing
  - [ ] Template placeholder `{patientName}` appears correctly substituted in SMS body; all six required variables are present
  - [ ] Templates can be updated by editing the SmsTemplate DB row; the updated template is used within 5 minutes (cache TTL) without redeployment (NFR-12)
  - [ ] Phone number is decrypted inside the service just before the Twilio call; plaintext phone is never written to logs
- **Files likely affected:** `backend/src/services/NotificationService.js`, `backend/src/helpers/smsFormat.js`
- **Estimated effort:** L (4–8 h)

---

### TASK-14 — SMS Retry Job with Configurable Max Attempts and PENDING Orphan Recovery

- **Layer:** API
- **Priority:** P1 (core)
- **Depends on:** TASK-13
- **Blocked by:** —
- **Description:** Implement `smsRetryJob.startRetryJob` using `node-cron` to run every 5 minutes. The job queries SmsLog entries that need retry under two conditions: (a) `status = FAILED` AND `attemptCount < SMS_MAX_RETRY_ATTEMPTS` (reads `parseInt(process.env.SMS_MAX_RETRY_ATTEMPTS) || 4`; with the default of 4, initial dispatch sets `attemptCount` to 1 after first failure, so retries occur at counts 1, 2, 3 — three retries satisfying NFR-11 / RISK-02); (b) `status = PENDING` AND `createdAt < NOW() - SMS_PENDING_TIMEOUT_MINUTES` minutes (reads env var with default 10; recovers SmsLog entries orphaned by a process crash before `dispatchSms` could update them — RISK-03). For each eligible log, reconstructs template body from the current appointment data, decrypts the phone number, calls `dispatchSms` (which handles its own `attemptCount` increment). Limits query to 20 entries per run. Logs job start/count/errors at appropriate Pino levels. This task requires new implementation work.
- **Implementation status:** Needs work — `smsRetryJob.js` exists but has two defects from the design review: (1) RISK-02: retry gate is hardcoded `attemptCount < 3`, delivering only 2 retries instead of the required minimum of 3; must be changed to read `SMS_MAX_RETRY_ATTEMPTS` (default 4). (2) RISK-03: the query only fetches `status: FAILED` entries; PENDING entries orphaned by a crash are never recovered. New work: change the threshold and add the PENDING orphan recovery query clause.
- **Acceptance criteria:**
  - [ ] Retry gate uses `parseInt(process.env.SMS_MAX_RETRY_ATTEMPTS) || 4` — with default 4, a failed SMS entry is retried exactly 3 times (NFR-11 / DD-02)
  - [ ] Setting `SMS_MAX_RETRY_ATTEMPTS=5` results in 4 retries; setting `SMS_MAX_RETRY_ATTEMPTS=2` results in 1 retry
  - [ ] The job query includes PENDING entries older than `SMS_PENDING_TIMEOUT_MINUTES` minutes (default 10) — recovers orphaned entries from process crashes (RISK-03 / DD-03)
  - [ ] An SmsLog entry with `status: PENDING` and `createdAt` older than `SMS_PENDING_TIMEOUT_MINUTES` is picked up and retried on the next job run
  - [ ] An SmsLog entry with `status: PENDING` and recent `createdAt` (legitimately in-flight) is NOT picked up
  - [ ] After `SMS_MAX_RETRY_ATTEMPTS` total attempts (`attemptCount >= SMS_MAX_RETRY_ATTEMPTS`), the entry remains `FAILED` and is NOT retried further
  - [ ] At most 20 SmsLog entries are processed per job run
  - [ ] Unit tests for the retry logic (threshold, PENDING recovery) are added to `backend/__tests__/unit/` (mock Prisma and dispatchSms)
- **Files likely affected:** `backend/src/jobs/smsRetryJob.js`, `backend/__tests__/unit/smsRetryJob.test.js` (new file)
- **Estimated effort:** M (2–4 h)

---

### TASK-15 — Frontend Authentication UI

- **Layer:** Frontend
- **Priority:** P1 (core)
- **Depends on:** TASK-06
- **Blocked by:** —
- **Description:** Implement the React authentication layer: `AuthContext` (provides `authenticated` state, `login`, `logout`), `ProtectedRoute` component (redirects to `/login` if not authenticated), `LoginPage` (username + password form, calls `POST /api/auth/login` via `api/client.js`, navigates to `/` on success, shows error on failure). The shared Axios client at `frontend/src/api/client.js` must send `withCredentials: true` and normalise API errors to `{ code, message, field, status }` shape for consistent handling across all components.
- **Implementation status:** Substantially implemented — `AuthContext.jsx`, `ProtectedRoute.jsx`, `LoginPage.jsx`, and `api/client.js` are complete.
- **Acceptance criteria:**
  - [ ] Visiting `/` when unauthenticated redirects to `/login`
  - [ ] Submitting the login form with correct credentials navigates to the booking page and shows the navigation bar
  - [ ] Submitting with wrong credentials shows an error message without navigating
  - [ ] Clicking "Log out" calls `POST /api/auth/logout`, clears the auth state, and redirects to `/login`
  - [ ] After logout, navigating to `/` redirects to `/login`
  - [ ] The Axios client normalises all API error responses to `{ code, message, field, status }` regardless of HTTP status
- **Files likely affected:** `frontend/src/context/AuthContext.jsx`, `frontend/src/components/ProtectedRoute.jsx`, `frontend/src/pages/LoginPage.jsx`, `frontend/src/api/client.js`
- **Estimated effort:** M (2–4 h)

---

### TASK-16 — Frontend Booking Form with SMS Status Banner

- **Layer:** Frontend
- **Priority:** P1 (core)
- **Depends on:** TASK-07, TASK-08, TASK-09, TASK-13
- **Blocked by:** —
- **Description:** Implement `BookingForm` with cascading dropdowns (Department → Doctor → Date → Slot). Department and doctor lists are fetched from the API on demand. Slot list is fetched when both doctor and date are set. Sunday detection blocks slot fetching and shows a warning. On submit, calls `POST /api/appointments` and displays the confirmation card with appointment details. Shows `SmsBanner` when `smsStatus` is not `SENT` (FAILED, PENDING_RETRY, or DISABLED), directing the receptionist to inform the patient verbally (NFR-11). Prevents duplicate submissions during loading. `BookingPage` wraps `BookingForm`.
- **Implementation status:** Substantially implemented — `BookingForm.jsx`, `BookingPage.jsx`, and `SmsBanner.jsx` are complete.
- **Acceptance criteria:**
  - [ ] Selecting a department populates the doctor dropdown; selecting a doctor and date populates available slots
  - [ ] Selecting a Sunday date shows an inline warning and does not load slots
  - [ ] Submitting a valid form shows the confirmation card with appointment ID, patient name, doctor, department, date, and time
  - [ ] Confirmation does NOT display the patient's phone number
  - [ ] `SmsBanner` appears when `smsStatus` is `FAILED`, `PENDING_RETRY`, or `DISABLED`; it is absent when `smsStatus` is `SENT`
  - [ ] The "Book another" button clears the confirmation and resets the form
  - [ ] Field-level validation errors (from 422 responses) appear beneath the appropriate input
  - [ ] Submit button is disabled while the request is in flight to prevent duplicate submissions
- **Files likely affected:** `frontend/src/components/BookingForm.jsx`, `frontend/src/pages/BookingPage.jsx`, `frontend/src/components/SmsBanner.jsx`
- **Estimated effort:** L (4–8 h)

---

### TASK-17 — Frontend Appointment Lookup with includeHistory Toggle

- **Layer:** Frontend
- **Priority:** P1 (core)
- **Depends on:** TASK-10, TASK-11, TASK-12
- **Blocked by:** —
- **Description:** Implement `AppointmentList` and `AppointmentsPage` so the receptionist can search by appointment ID (UUID) or patient phone number. By default the phone search calls `GET /api/appointments?phone=<phone>` and returns CONFIRMED appointments only. A clearly labelled toggle ("Show history") passes `includeHistory=true` to also retrieve CANCELLED and RESCHEDULED appointments for the same patient — this is required to give receptionists full access to FR-05 scope on follow-up calls (GAP-02 / DD-07). Search results display appointment ID, patient name, doctor, department, date, time, and status. CONFIRMED appointments show a "Manage →" button to enter the cancel/reschedule flow. This task requires new frontend work.
- **Implementation status:** Needs work — `AppointmentList.jsx` and `AppointmentsPage.jsx` exist and handle search by ID or phone, but do not expose the `includeHistory=true` toggle. The API already supports the parameter (TASK-10); only the UI is missing. New work: add a checkbox or toggle in `AppointmentList` (or `AppointmentsPage`) that appends `includeHistory=true` to the phone search call when enabled.
- **Acceptance criteria:**
  - [ ] Searching by UUID calls `GET /api/appointments/:id` and displays a single result
  - [ ] Searching by phone number calls `GET /api/appointments?phone=<phone>` and displays matching appointments
  - [ ] By default (toggle off), only CONFIRMED appointments are shown in phone results
  - [ ] When the "Show history" toggle is enabled, the search calls with `includeHistory=true` and also displays CANCELLED and RESCHEDULED appointments
  - [ ] Status badges visually distinguish CONFIRMED (green), CANCELLED (red), and RESCHEDULED (grey)
  - [ ] "No appointments found" message shown when results are empty
  - [ ] CONFIRMED appointments show a "Manage →" action; CANCELLED and RESCHEDULED do not
  - [ ] Appointment results do NOT display the patient's phone number
- **Files likely affected:** `frontend/src/components/AppointmentList.jsx`, `frontend/src/pages/AppointmentsPage.jsx`
- **Estimated effort:** S (< 2 h)

---

### TASK-18 — Frontend Appointment Management: Cancel and Reschedule

- **Layer:** Frontend
- **Priority:** P1 (core)
- **Depends on:** TASK-11, TASK-12, TASK-13
- **Blocked by:** —
- **Description:** Implement `CancelReschedule` component. After selecting a CONFIRMED appointment from `AppointmentList`, the receptionist sees the appointment details and two action buttons: "Cancel Appointment" and "Reschedule". Cancellation requires a browser confirmation dialog before calling `PATCH /api/appointments/:id/cancel`. Rescheduling shows a new date picker and slot dropdown, fetching available slots from `GET /api/slots?doctorId=…&date=…`, then calls `PATCH /api/appointments/:id/reschedule`. In both cases, `SmsBanner` appears if SMS delivery was not successful. A "Back to search" link returns to the lookup view.
- **Implementation status:** Substantially implemented — `CancelReschedule.jsx` is complete with cancel confirmation, reschedule form, and `SmsBanner` integration.
- **Acceptance criteria:**
  - [ ] Clicking "Cancel Appointment" shows a browser confirmation dialog; confirmed → calls cancel endpoint; result screen shows "Appointment Cancelled" with `SmsBanner` if SMS failed
  - [ ] Clicking "Reschedule" shows a date picker and slot dropdown for the same doctor; submitting the form calls the reschedule endpoint; result screen shows the new appointment ID and slot with `SmsBanner` if SMS failed
  - [ ] Selecting a Sunday in the reschedule form shows an inline warning
  - [ ] API errors (409 slot conflict, 404 not found) are shown to the receptionist as readable messages
  - [ ] "← Back to search" navigates back to `AppointmentList`
  - [ ] Patient phone number is never displayed at any point in this flow
- **Files likely affected:** `frontend/src/components/CancelReschedule.jsx`, `frontend/src/components/SmsBanner.jsx`
- **Estimated effort:** M (2–4 h)

---

### TASK-19 — Backend Unit Tests

- **Layer:** Test
- **Priority:** P1 (core)
- **Depends on:** TASK-05, TASK-06, TASK-08
- **Blocked by:** —
- **Description:** Unit tests for all pure helpers and service modules, located in `backend/__tests__/unit/`. Tests must use Jest with synthetic patient data (no real phone numbers); no real Twilio calls; no real DB connection needed for pure helpers. Required test files and their key scenarios: `crypto.test.js` (round-trip, random IV, tamper detection, missing env vars), `sanitize.test.js` (object masking AND `redactUrlPhone` — currently missing from this file), `smsFormat.test.js` (interpolate, formatDate, formatTime), `schemas.test.js` (BookAppointment/Reschedule/Login validation), `SlotService.test.js` (18 slots, generateAllSlots bounds, validateSlot), `smsRetryJob.test.js` (new file: retry gate uses env var, PENDING orphan age threshold, entries at or above max attempts are not retried).
- **Implementation status:** Needs work — `crypto.test.js`, `smsFormat.test.js`, `schemas.test.js`, and `SlotService.test.js` are substantially complete. `sanitize.test.js` exists but does not test `redactUrlPhone` (new function from TASK-05). `smsRetryJob.test.js` does not exist and must be created (TASK-14's new logic).
- **Acceptance criteria:**
  - [ ] `npm run test:unit` from `backend/` passes all unit tests with no failures
  - [ ] `sanitize.test.js` includes tests for `redactUrlPhone`: URL with phone param → REDACTED, URL without phone param → unchanged, URL with other query params → other params preserved
  - [ ] `smsRetryJob.test.js` exists and tests: (a) entries with `attemptCount < SMS_MAX_RETRY_ATTEMPTS` are included; (b) entries with `attemptCount >= SMS_MAX_RETRY_ATTEMPTS` are excluded; (c) PENDING entries older than `SMS_PENDING_TIMEOUT_MINUTES` are included; (d) PENDING entries younger than the threshold are excluded
  - [ ] No test uses real phone numbers, real credentials, or connects to a real database or Twilio
  - [ ] All existing unit tests continue to pass
- **Files likely affected:** `backend/__tests__/unit/sanitize.test.js`, `backend/__tests__/unit/smsRetryJob.test.js` (new file)
- **Estimated effort:** M (2–4 h)

---

### TASK-20 — Backend Integration Tests

- **Layer:** Test
- **Priority:** P1 (core)
- **Depends on:** TASK-06, TASK-07, TASK-08, TASK-09, TASK-10, TASK-11, TASK-12, TASK-13, TASK-14
- **Blocked by:** TASK-14 — smsRetryJob env-var threshold and PENDING orphan recovery must be implemented before those integration scenarios can be asserted
- **Description:** End-to-end API tests using Supertest against a real PostgreSQL test database. Test suites in `backend/__tests__/integration/`: `auth.test.js` (login, logout, rate limiting, protected routes), `doctors.test.js` (departments and doctors lists), `slots.test.js` (available slots, post-booking slot removal, post-cancellation slot restoration), `appointments.test.js` (booking, lookup by ID, lookup by phone, cancel, reschedule, double-booking prevention, validation edge cases, concurrency). Two test scenarios must be added to existing files: (a) `includeHistory=true` integration test in `appointments.test.js` — book, cancel, then verify phone lookup with and without the flag; (b) rolling session header test in `auth.test.js` — verify that an authenticated request refreshes the `Set-Cookie` expiry when `rolling: true` is active.
- **Implementation status:** Needs work — `auth.test.js`, `doctors.test.js`, `slots.test.js`, and `appointments.test.js` are substantially complete. Two new test cases are required: `includeHistory=true` behaviour (GAP-02) and session rolling header verification (RISK-05 fix).
- **Acceptance criteria:**
  - [ ] `npm run test:integration` from `backend/` passes all integration tests with no failures
  - [ ] `appointments.test.js` contains a test that: (1) books an appointment, (2) cancels it, (3) calls `GET /api/appointments?phone=…` without `includeHistory` → returns 0 results, (4) calls with `includeHistory=true` → returns 1 result with `status: 'CANCELLED'`
  - [ ] `auth.test.js` contains a test that logs in and then verifies the response to a subsequent authenticated request includes a `Set-Cookie` header that resets the session expiry (rolling behaviour)
  - [ ] All existing integration tests in all four files pass without modification
  - [ ] Tests use synthetic patient data; no real phone numbers or Twilio credentials are used
- **Files likely affected:** `backend/__tests__/integration/appointments.test.js`, `backend/__tests__/integration/auth.test.js`
- **Estimated effort:** M (2–4 h)

---

## Blocked Tasks Summary

| Task | Blocked by | Reason |
|---|---|---|
| TASK-20 | TASK-14 | smsRetryJob integration test scenarios cannot be asserted until the PENDING orphan recovery and env-var threshold are implemented in TASK-14 |

---

## Out-of-Scope (not in this plan)

- Patient self-service booking, cancellation, or rescheduling via any channel
- Multi-receptionist credential management UI (v1 uses a single shared credential via env vars)
- Doctor-facing portal or doctor login
- Reporting, analytics, or appointment audit dashboards
- WhatsApp, email, push, IVR notification channels
- Multi-branch or multi-clinic support
- Payment processing or insurance handling
- Automatic data-retention enforcement or DPDP Act individual-rights mechanisms (C-01 through C-05 from design review are deferred to post-v1 with Legal/Product owners)
- Redis-backed session store for multi-instance deployments (deferred to production hardening; in-memory store is acceptable for v1 single-instance)
- Distributed-lock protection for the SMS retry cron job (GAP-06 deferred; acceptable at v1 single-instance profile)
- Key rotation procedure for `PHONE_ENCRYPTION_KEY` and `PHONE_HMAC_SECRET` (deferred; requires an explicit migration that re-encrypts all rows)
- Frontend component tests (no existing frontend test infrastructure; out of scope for v1)

---

## Requirements Traceability Summary

| Requirement | Implementing Task(s) | Notes |
|---|---|---|
| FR-01 (Auth) | TASK-06, TASK-15 | rolling: true is a RISK-05 fix needed in TASK-06 |
| FR-02 (Dept/Doctor config) | TASK-04, TASK-07 | DB-driven; no code change to add/remove dept/doctor |
| FR-03 (Booking) | TASK-09, TASK-16 | |
| FR-04 (Slot rules) | TASK-08, TASK-09 | 18 slots 10:00–18:30, Mon–Sat, Serializable TX |
| FR-05 (Lookup) | TASK-10, TASK-17 | includeHistory toggle needed in UI (TASK-17) to fully satisfy |
| FR-06 (Cancellation) | TASK-11, TASK-18 | |
| FR-07 (Rescheduling) | TASK-12, TASK-18 | RESCHEDULED status is approved extension (DD-01) |
| FR-08 (SMS) | TASK-13, TASK-14 | Retry ≥ 3 times requires TASK-14 fix (RISK-02) |
| NFR-06 (Concurrency) | TASK-02, TASK-09, TASK-12 | Serializable TX + partial unique index |
| NFR-07 (Encryption) | TASK-05 | AES-256-GCM; keys in env vars |
| NFR-08 (No phone in logs) | TASK-05 | redactUrlPhone fix is new work in TASK-05 (RISK-04) |
| NFR-11 (SMS retries ≥ 3) | TASK-14 | SMS_MAX_RETRY_ATTEMPTS=4 fix is new work in TASK-14 (RISK-02) |
| NFR-12 (Configurable) | TASK-03, TASK-04, TASK-13 | Env vars + DB-driven templates/departments |

---

## Stale Skill Notes

No stale skills identified. The architecture correctly uses the Express / Prisma / React / Jest stack described in `.claude/skills/project-conventions/SKILL.md`. The healthcare-data-privacy skill aligns with the AES-256-GCM + HMAC-SHA-256 implementation. The frontend-backend-change skill applies to TASK-17 (includeHistory toggle crosses the API/UI boundary). No skill business rules (slot times, Sunday blocking, SMS, departments) conflict with the approved requirements.
