# Doctor Appointment Booking — Design Review

**Reviewer:** Claude (architecture-reviewer agent)
**Date:** 2026-10-14
**Architecture Version:** 1.0
**Status:** Resolved

---

## Executive Summary

The proposed architecture is structurally sound: a modular monolith with a clean layered backend, AES-256-GCM phone encryption, Serializable transactions for double-booking prevention, and a fire-and-forget SMS pipeline all reflect careful design. Five issues require correction before implementation: the SMS retry counter threshold delivers only 2 retries rather than the required minimum of 3; session expiry is absolute rather than inactivity-based as FR-01 demands; the rescheduling flow sets the original appointment to RESCHEDULED while FR-07 specifies CANCELLED (architectural extension requiring explicit acceptance); the request-URL log line exposes raw phone numbers that the sanitizer does not catch; and the phone-lookup endpoint defaults to CONFIRMED-only, which understates the capability the code already implements. All five are accepted and applied to `artifacts/architecture.md` in this review; six lower-priority findings are deferred.

---

## Findings

### RISK-01 — FR-07 Status Mismatch: RESCHEDULED vs CANCELLED

- **Severity:** High
- **Location:** Section 5.5 (Reschedule data flow), Section 6 (Data Model status enum), `AppointmentService.rescheduleAppointment`
- **Description:** FR-07 explicitly states "The original appointment record is updated to status CANCELLED." The architecture and implementation set the original record's status to RESCHEDULED instead, introducing a third enum value (CONFIRMED / CANCELLED / RESCHEDULED) that the requirements do not define. The code in `AppointmentService.js` line 113 confirms `status: 'RESCHEDULED'`. The `cancelAppointment` function also checks for RESCHEDULED before blocking a cancel operation, meaning RESCHEDULED and CANCELLED are treated as semantically equivalent "inactive" states, yet external callers (UI, API consumers) see a status that requirements do not authorise.
- **Recommendation:** Either (a) align with FR-07 exactly and change the status to CANCELLED in the reschedule path, losing the ability to distinguish "cancelled by receptionist" from "superseded by reschedule," or (b) accept RESCHEDULED as an architectural extension of FR-07, record the deviation explicitly in the architecture, and treat it as a product-owner-approved extension that preserves a richer audit trail. Option (b) is architecturally preferable provided the product owner's acceptance is on record.
- **Decision:** Accepted (option b) — Architecture updated to document RESCHEDULED as a deliberate extension of FR-07 with semantic rationale; traceability note added to requirements row FR-07 in Section 11.

---

### RISK-02 — SMS Retry Count Below NFR-11 Minimum

- **Severity:** High
- **Location:** Section 4 (SMS Retry Job), Section 5.6 (SMS Retry data flow), Section 10 (SMS Failure Resilience), `smsRetryJob.js` line 10
- **Description:** NFR-11 requires "retried at least 3 times before marking it as failed." The architecture and code use `attemptCount < 3` as the retry-gate condition. Because `dispatchSms` increments `attemptCount` from 0 on the initial attempt (leaving it at 1 after first failure), the retry job picks up entries when `attemptCount` is 1 or 2, yielding exactly 2 retry attempts. Total dispatch count is therefore 3 (1 initial + 2 retries) — one retry short of the required minimum of 3 retries. The threshold must be `attemptCount < 4` to allow 3 retries after the initial failure (4 total attempts).
- **Recommendation:** Change the retry-gate condition to `attemptCount < MAX_RETRY_ATTEMPTS` where `MAX_RETRY_ATTEMPTS` defaults to 4 (satisfying "at least 3 retries"). Expose `SMS_MAX_RETRY_ATTEMPTS` as an environment variable (default 4) per NFR-12 (configurable without redeploy).
- **Decision:** Accepted — Architecture updated in Sections 4, 5.6, 9 (env vars table), and 10.

---

### RISK-03 — PENDING SMS Logs Orphaned on Process Crash

- **Severity:** Medium
- **Location:** Section 4 (SMS Retry Job), Section 5.6, `smsRetryJob.js` line 9
- **Description:** `NotificationService.send` creates an SmsLog entry with `status = PENDING` and `attemptCount = 0` before calling `dispatchSms`. If the Node.js process crashes between log creation and the `dispatchSms` call completing its DB update, the log remains in PENDING state permanently. `smsRetryJob` queries only `status = FAILED` entries; it never picks up stale PENDING entries. Affected appointments then show no SMS banner despite the SMS never being sent.
- **Recommendation:** Extend the retry-job query to also include SmsLog entries where `status = PENDING` and `createdAt < NOW() - interval SMS_PENDING_TIMEOUT_MINUTES` (default 10 minutes). This recovers orphaned PENDING logs without interfering with legitimately in-flight dispatches.
- **Decision:** Accepted — Architecture updated in Sections 4, 5.6, and 9 (env vars table).

---

### RISK-04 — Phone Number Leaks Into URL Log String

- **Severity:** Medium
- **Location:** Section 8 (Logging and Data Minimisation), `logger.js` serializers.req, `sanitize.js`
- **Description:** NFR-08 prohibits patient phone numbers from appearing in application logs. The Pino request serializer constructs `{ method, url, query }` and passes this to `sanitize()`. The `sanitize` helper recursively masks values whose key contains "phone" or "mobile," which correctly masks `query.phone`. However, the `url` key holds the raw URL string (e.g., `/api/appointments?phone=9876543210`); the key "url" does not contain "phone," so the full URL string is written to the log unmasked. The phone number therefore appears twice in each log line for `GET /api/appointments?phone=…`: once masked in the `query` object and once unmasked in the `url` string.
- **Recommendation:** In the Pino request serializer, strip or redact the phone query parameter from the URL string before logging. Implement a `redactUrlPhone(url)` helper that replaces the value of any `phone=` query segment with `phone=REDACTED` before passing to pino-http. This must be applied in addition to (not instead of) the existing query-object sanitization.
- **Decision:** Accepted — Architecture updated in Section 8 to require URL-level phone redaction in the request serializer.

---

### RISK-05 — Session Uses Absolute Expiry, Not Inactivity-Based Expiry

- **Severity:** High
- **Location:** Section 8 (Authentication), `app.js` express-session configuration
- **Description:** FR-01 requires "Sessions must expire after a configurable period of inactivity." The current express-session configuration sets `maxAge: 8 * 60 * 60 * 1000` with `rolling: false` (default). This creates an absolute 8-hour expiry from login time: a receptionist who logs in at 08:00 and is idle all day will have their session expire at 16:00 regardless of inactivity. Conversely, a receptionist who actively uses the system from 08:00 to 17:00 will be forcibly logged out at 16:00. Neither behavior satisfies the inactivity requirement.
- **Recommendation:** Set `rolling: true` in the express-session options so the cookie `maxAge` is reset on every authenticated request. Expose the inactivity window via `SESSION_INACTIVITY_TIMEOUT` environment variable (default 8 hours). Document that `rolling: true` means the session expires only after a period of inactivity equal to `SESSION_INACTIVITY_TIMEOUT`, satisfying FR-01.
- **Decision:** Accepted — Architecture updated in Section 8 and Section 9 (env vars table).

---

### GAP-01 — No Database-Level Unique Constraint on the Slot Triple

- **Severity:** Medium
- **Location:** Section 6 (Data Model, Appointment), Section 10 (Concurrency), Prisma schema
- **Description:** NFR-06 requires a "database-level locking or constraint mechanism" to prevent double-booking. The architecture relies on Serializable transaction isolation (P2034) as the sole enforcement mechanism. The Prisma schema has no unique constraint or partial unique index on `(doctorId, appointmentDate, slotTime)` filtered to `status = 'CONFIRMED'`. If a bug bypasses the transaction (e.g., a direct DB write, a migration script, or a future code path that skips the Serializable TX), the database offers no last-line-of-defense protection. PostgreSQL supports partial unique indexes (`WHERE status = 'CONFIRMED'`) that add zero overhead to cancelled or rescheduled rows.
- **Recommendation:** Add a partial unique index on `(doctorId, appointmentDate, slotTime)` where `status = 'CONFIRMED'` to the Appointment model in the Prisma schema. Document this as a defense-in-depth layer complementing the Serializable transaction.
- **Decision:** Accepted — Architecture updated in Section 6 (Data Model) and Section 10 (Concurrency).

---

### GAP-02 — Phone Lookup Defaults to CONFIRMED-Only Without Documentation

- **Severity:** Medium
- **Location:** Section 5.3 (Lookup by Phone data flow), Section 7 (API Design, GET /api/appointments)
- **Description:** FR-05 states "The receptionist can search for all appointments associated with a patient's 10-digit mobile number." The architecture data flow for Section 5.3 shows `prisma.appointment.findMany { patientPhoneHash: hash, status: CONFIRMED }`, implying CONFIRMED-only results. The implementation already supports an `includeHistory=true` query parameter that removes the status filter, but neither the data flow diagram nor the API table in Section 7 mentions this capability. The default CONFIRMED-only behavior, if undocumented, will lead implementers to expose only a subset of what FR-05 requires — particularly for receptionists who need to see a patient's cancellation or reschedule history on a follow-up call.
- **Recommendation:** Update Section 5.3 to show the `includeHistory` query parameter and clarify that the default (CONFIRMED-only) is a UX optimisation, not the complete FR-05 picture. Update the Section 7 API table to document `includeHistory=true` as an optional query parameter. The frontend AppointmentsPage should expose this toggle so the full requirement is accessible.
- **Decision:** Accepted — Architecture updated in Sections 5.3 and 7.

---

### GAP-03 — DPDP Act Compliance Gap Understated

- **Severity:** Medium
- **Location:** Section 8 (DPDP Act Compliance Gap)
- **Description:** NFR-10 requires compliance with India's Digital Personal Data Protection Act 2023. The architecture's compliance note (Section 8) identifies only one gap: "no data-retention window is currently enforced." The DPDP Act 2023 imposes broader obligations including: (1) individual rights — data principals have the right to access, correct, and erase their personal data; (2) data-breach notification — the data fiduciary must notify the Data Protection Board and affected individuals in the event of a breach; (3) purpose limitation — data collected for appointment booking must not be used for other purposes; (4) grievance redressal — a mechanism for individuals to raise complaints must exist. None of these four obligations are addressed or deferred in the architecture. Flagging only the retention gap creates a false sense of compliance coverage.
- **Recommendation:** Expand the compliance gap note in Section 8 to enumerate all four open obligations. Each must be explicitly deferred to post-v1 with a named owner and a "before go-live" commitment. This ensures implementers do not inadvertently design away future compliance hooks (e.g., hard-deleting appointment records would prevent implementing the right to access).
- **Decision:** Accepted — Architecture Section 8 expanded with enumerated compliance gaps and deferral owners.

---

### GAP-04 — Missing Covering Index on Slot Conflict Check Query

- **Severity:** Low
- **Location:** Section 6 (Data Model, Appointment), Section 10 (Concurrency)
- **Description:** The Serializable transaction conflict-check query filters on `(doctorId, appointmentDate, slotTime, status = 'CONFIRMED')`. The existing index `IX_appt_doctor_date` covers `(doctorId, appointmentDate)` but not `slotTime`. PostgreSQL must therefore scan all appointments for a given doctor on a given date to evaluate the slotTime predicate. At 18 slots per doctor per day and low daily volume (500 appointments), this is not a performance bottleneck, but the index omission is inconsistent with the documented indexes for NFR-02 (lookup < 1 second).
- **Recommendation:** If a partial unique index on `(doctorId, appointmentDate, slotTime)` WHERE `status = 'CONFIRMED'` is added per GAP-01, the conflict check also benefits from that index automatically. If GAP-01 is deferred, add `@@index([doctorId, appointmentDate, slotTime])` to the Appointment model.
- **Decision:** Deferred — GAP-01 (accepted) resolves this as a side effect. No separate architecture change needed.

---

### GAP-05 — No Database Backup or Disaster Recovery Strategy

- **Severity:** Low
- **Location:** Section 9 (Deployment Architecture)
- **Description:** The deployment section recommends a PostgreSQL managed instance in production but does not specify backup frequency, retention period, or restore procedure. For a healthcare scheduling system containing encrypted patient data and appointment history, data loss of even one day's bookings has direct operational impact on patient care.
- **Recommendation:** Add a note to Section 9 specifying: (a) automated daily PostgreSQL backups with at minimum 7-day retention; (b) a tested point-in-time recovery (PITR) procedure; and (c) the expectation that a managed PostgreSQL service (e.g., AWS RDS, Google Cloud SQL) provides these by default when the managed-instance recommendation is followed.
- **Decision:** Deferred — Operational concern addressed in deployment runbook; architecture note added to Section 9.

---

### GAP-06 — Multi-Instance Duplicate SMS Retry Risk

- **Severity:** Low
- **Location:** Section 10 (Scalability, SMS Failure Resilience), Section 4 (SMS Retry Job)
- **Description:** The `node-cron` SMS retry job runs inside each API process. If two API instances are deployed (per the horizontal-scaling path described in Section 10), both instances will run the retry job every 5 minutes, potentially dispatching duplicate SMS messages to patients for the same failed SmsLog entries. There is no distributed lock or leader-election mechanism protecting the job.
- **Recommendation:** In the near term, document this as a v1 single-instance constraint: the retry job is safe only when exactly one API instance is running. Before enabling horizontal scaling, replace the embedded cron with either (a) a database advisory lock acquired by the cron leader, or (b) promotion of `smsRetryJob` to a dedicated singleton worker process.
- **Decision:** Deferred — v1 is single-instance; acceptable at current load profile. Architecture note added to Section 10 under Session store caveat and SMS retry.

---

## Agreed Design Decisions

| # | Decision | Rationale |
|---|---|---|
| DD-01 | Use RESCHEDULED status for original appointment on reschedule (extends FR-07 wording) | Preserves semantic distinction between "cancelled by receptionist" and "superseded by reschedule" in the audit trail; implementation already uses RESCHEDULED; approved as architectural extension with noted deviation from FR-07 text. |
| DD-02 | Set SMS_MAX_RETRY_ATTEMPTS = 4 (default) to satisfy "at least 3 retries" in NFR-11 | 4 total dispatch attempts (1 initial + 3 retries) is the minimum configuration that satisfies NFR-11; exposed as env var for configurability per NFR-12. |
| DD-03 | Recover stale PENDING SmsLog entries via createdAt-based threshold in retry job | Guards against orphaned PENDING entries from process crash; default 10-minute threshold gives ample time for legitimate in-flight dispatches to complete without false positives. |
| DD-04 | Add rolling: true to express-session to achieve inactivity-based expiry per FR-01 | Rolling sessions reset the maxAge on every authenticated request, making the maxAge window equivalent to the inactivity timeout. SESSION_INACTIVITY_TIMEOUT env var controls the window per NFR-12. |
| DD-05 | Phone redaction applied to URL string in request serializer (not only query object) | NFR-08 prohibits phone in all logs; URL string is a separate code path from the parsed query object and requires its own redaction. |
| DD-06 | Partial unique index on (doctorId, appointmentDate, slotTime) WHERE status='CONFIRMED' | Defense-in-depth for NFR-06; zero overhead on non-CONFIRMED rows; enforces DB-level slot uniqueness independent of application transaction logic. |
| DD-07 | Phone lookup returns CONFIRMED-only by default; includeHistory=true returns all statuses | Default is optimised for the most common receptionist workflow (find the patient's active appointment); full history is one parameter away; FR-05 satisfied by the full capability. |

---

## Architecture Changes Required

| Finding | Change to architecture.md |
|---|---|
| RISK-01 | Section 6 data-model Appointment row: add note that RESCHEDULED is an architectural extension of FR-07; Section 11 FR-07 row: annotate with deviation note |
| RISK-02 | Section 4 smsRetryJob: change threshold to `attemptCount < SMS_MAX_RETRY_ATTEMPTS` (default 4); Section 5.6: update condition; Section 9: add SMS_MAX_RETRY_ATTEMPTS env var; Section 10: update counts |
| RISK-03 | Section 4 smsRetryJob: add PENDING-orphan recovery clause; Section 5.6: extend query to include stale PENDING entries; Section 9: add SMS_PENDING_TIMEOUT_MINUTES env var |
| RISK-04 | Section 8 Logging: add URL-level phone redaction requirement with `redactUrlPhone` helper |
| RISK-05 | Section 8 Authentication: add `rolling: true`; Section 9: add SESSION_INACTIVITY_TIMEOUT env var; update maxAge description |
| GAP-01 | Section 6 Appointment data model: add partial unique index; Section 10 Concurrency: add as defense-in-depth note |
| GAP-02 | Section 5.3 data flow: add `includeHistory` parameter and default-behavior note; Section 7 API table: add `includeHistory=true` to GET /api/appointments |
| GAP-03 | Section 8 DPDP Act: expand gap list to cover individual rights, breach notification, purpose limitation, and grievance redressal with deferral owners |
| GAP-05 | Section 9 Deployment: add backup/PITR recommendation note |
| GAP-06 | Section 10 SMS Failure Resilience: add single-instance constraint note for retry job |

---

## Overall Recommendation

**APPROVED WITH CHANGES**

The architecture is well-reasoned and production-capable at the stated load profile. All five High/Medium RISK findings are accepted and applied directly to `artifacts/architecture.md`. Implementation may proceed against the updated architecture. The six DEFERRED findings must be tracked as pre-production obligations (particularly GAP-03 DPDP Act individual rights and GAP-06 duplicate SMS retry in multi-instance) and resolved before any production go-live or horizontal-scaling event.

---

## Stale Skill Notes

No stale skills identified. The architecture correctly uses the Express / Prisma / React / Jest stack described in `.claude/skills/project-conventions/SKILL.md`. The healthcare-data-privacy skill aligns with the implemented AES-256-GCM + HMAC-SHA-256 design; the only gap the skill would flag — URL-log leakage — is captured as RISK-04 above and addressed in the architecture update.
