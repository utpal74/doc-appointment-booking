# Doctor Appointment Booking — Requirements

**Version:** 1.0
**Date:** 2026-10-14
**Status:** Approved

---

## 1. Overview

HealthCare Clinic (single branch) needs a browser-based tool that lets receptionists book, cancel, reschedule, and look up patient appointments while the patient is on the phone — no patient registration or app required. Every booking change triggers an SMS confirmation to the patient's Indian mobile number. The system must prevent double-booking even when multiple receptionists operate simultaneously.

---

## 2. Actors

| Actor | Role |
|---|---|
| Receptionist | Authenticated clinic staff who operates the browser UI to manage appointments on behalf of calling patients |
| Patient | Caller who has no account; identified by full name and 10-digit Indian mobile number; receives SMS confirmations |
| SMS Provider (Twilio) | External service that delivers SMS to the patient; receives only the patient's phone number |

---

## 3. Functional Requirements

### FR-01 — Receptionist Authentication
- Only receptionists have accounts in the system; patients do not register or log in.
- A receptionist must authenticate (username and password) before accessing any booking function.
- Sessions must expire after a configurable period of inactivity.

### FR-02 — Department and Doctor Configuration
- The system must support exactly three departments at launch: Cardiology, General Medicine, and Bone Health (Orthopaedics).
- Each department must have at least two doctors configured at launch:
  - Cardiology: Dr. Arjun Mehta, Dr. Nisha Kapoor
  - General Medicine: Dr. Priya Sharma, Dr. Suresh Iyer
  - Bone Health (Orthopaedics): Dr. Rajesh Patel, Dr. Ananya Bose
- Departments and their doctor rosters must be configurable (add, remove, rename) without a code change or redeployment.

### FR-03 — Appointment Booking
- The receptionist provides: patient full name, a 10-digit Indian mobile number (must pass format validation), target department, and optionally a specific doctor.
- If no doctor is specified, the system selects one at random from available doctors in the chosen department who have at least one free slot on the requested date.
- If no doctor is specified and no doctor in the department has a free slot on the requested date, the system returns an informative error; no booking is created.
- The system assigns a random free slot from the selected doctor's availability on the requested date; the receptionist may override this and choose a specific slot from a displayed list of free slots.
- Each successful booking is assigned a globally unique appointment ID.
- The new appointment's status is set to CONFIRMED.
- The receptionist sees all appointment details (ID, patient name, doctor, department, date, time, status) upon confirmation.
- The entire booking operation completes within 3 seconds under normal load.

### FR-04 — Slot Rules
- Appointment slots are 30 minutes in duration.
- Available booking times are 10:00, 10:30, 11:00, ..., 18:00, 18:30 (18 slots per doctor per day).
- Slots are available Monday through Saturday; Sundays cannot be booked.
- A slot is identified by the combination of (doctor, date, start time).
- A slot already associated with a CONFIRMED appointment cannot be assigned to another booking (no double-booking).
- The slot availability check and assignment must be atomic to prevent race conditions when two receptionists book concurrently.

### FR-05 — Appointment Lookup
- The receptionist can search for an appointment by its unique appointment ID.
- The receptionist can search for all appointments associated with a patient's 10-digit mobile number.
- Search results display: appointment ID, patient name, doctor, department, date, time, and status.
- A lookup operation completes within 1 second under normal load.

### FR-06 — Appointment Cancellation
- The receptionist can cancel any CONFIRMED appointment by its appointment ID.
- Upon cancellation the appointment's status changes to CANCELLED.
- The slot previously held by the cancelled appointment immediately becomes available for new bookings.
- An SMS notification is sent to the patient confirming the cancellation.

### FR-07 — Appointment Rescheduling
- The receptionist can reschedule a CONFIRMED appointment to a new date/time slot (same or different doctor, same or different department).
- The old slot is freed at the same instant the new slot is claimed (atomic swap to prevent gaps or double-booking).
- A new appointment record is created with status CONFIRMED and a reference (foreign key) to the original appointment ID.
- The original appointment record is updated to status CANCELLED.
- An SMS notification is sent to the patient with the new appointment details.

### FR-08 — SMS Notifications
- An SMS is sent to the patient after every successful booking (FR-03), cancellation (FR-06), and reschedule (FR-07).
- Message content is governed by per-event templates (booking, cancellation, reschedule). Templates must be editable without a code change or redeployment.
- Each template must include at minimum: patient name, doctor name, department, appointment date, appointment time, and appointment ID.
- If an SMS send fails, the system retries the send at least 3 times before marking it as failed.
- Any SMS that remains undelivered after all retries is surfaced to the receptionist in the UI with enough detail to identify the affected appointment.
- Retry scheduling must not block the primary booking response; retries run asynchronously.

---

## 4. Non-Functional Requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-01 | Performance | An appointment booking operation (FR-03) must complete in under 3 seconds at the 95th percentile under normal load. |
| NFR-02 | Performance | A slot or appointment lookup (FR-05) must complete in under 1 second at the 95th percentile under normal load. |
| NFR-03 | Usability | An untrained receptionist must be able to complete a new booking end-to-end in under 2 minutes without assistance. |
| NFR-04 | Scalability | The system must support at least 10 receptionists operating concurrently without data corruption or noticeable degradation. |
| NFR-05 | Scalability | The system must sustain at least 500 appointments booked per day. |
| NFR-06 | Concurrency | Slot assignment must use a database-level locking or constraint mechanism to guarantee no double-booking under concurrent write load. |
| NFR-07 | Security — Encryption | Patient phone numbers must be encrypted at rest using AES-256 before being written to the database. Decryption keys must be stored outside source code, in environment configuration. |
| NFR-08 | Security — Logging | Patient phone numbers must never appear in application logs, error messages, metrics, traces, or API error responses. |
| NFR-09 | Security — Data Minimisation | The SMS provider (Twilio) receives only the patient's phone number and the rendered message text; no other patient or appointment fields are transmitted. |
| NFR-10 | Privacy — Compliance | All personal data handling must comply with India's Digital Personal Data Protection Act, 2023 (DPDP Act). This includes lawful purpose limitation, storage limitation, and individual rights where applicable. |
| NFR-11 | SMS Reliability | Failed SMS sends must be retried at least 3 times. The final failure state must be persisted and surfaced to the receptionist. |
| NFR-12 | Configuration | Departments, doctor rosters, and SMS message templates must be configurable without a code change or redeployment (e.g., via environment variables or a configuration file external to compiled/deployed code). |
| NFR-13 | Stack | Frontend: React with Tailwind CSS. Backend: Node.js with Express. Database: PostgreSQL accessed via Prisma ORM. SMS: Twilio SDK. Test framework: Jest. |

---

## 5. Out of Scope

- Patient self-booking via any channel (web, app, IVR)
- Payment processing or insurance claim handling
- Medical records, clinical notes, or health data beyond appointment scheduling
- Multi-branch or multi-clinic support
- Doctor-facing portal or doctor login
- IVR, voice bots, or automated phone handling
- WhatsApp, email, or push notification channels
- Patient account management or self-service cancellation/rescheduling
- Reporting, analytics, or audit dashboards
- Integration with any third-party practice management or EHR system

---

## 6. Open Questions / Assumptions

| # | Question / Assumption | Owner | Status |
|---|---|---|---|
| A-01 | **Assumption:** Receptionist authentication for v1 uses simple username + password credentials; multi-factor authentication is not required in this version. | BA / Tech Lead | Assumed |
| A-02 | **Assumption:** All slot times are in Indian Standard Time (IST, UTC+5:30). The backend stores and returns timestamps in UTC with consistent timezone annotation. | BA / Arch | Assumed |
| A-03 | **Assumption:** "Configurable without a code change" means values are stored in a configuration file or environment variables that operators can update and reload without redeploying the application. A database-driven admin UI is not required for v1. | BA | Assumed |
| A-04 | **Assumption:** Appointment IDs are UUID v4 strings — globally unique and non-guessable. | Arch | Assumed |
| A-05 | **Assumption:** When the system picks a random doctor (FR-03), it selects uniformly at random from doctors who have at least one free slot on the requested date. The receptionist must supply an explicit date; no default date is implied. | BA | Assumed |
| A-06 | **Assumption:** SMS retry strategy uses exponential backoff with a configurable maximum retry count (minimum 3). Specific delay intervals are an implementation detail for the architecture stage. | Arch | Assumed |
| A-07 | **Assumption:** No explicit data-retention window is stated in the user story. Appointment records are retained indefinitely until a formal data-retention policy is established. This is flagged as a DPDP Act compliance gap to be resolved before go-live. | Legal / BA | Open |
| A-08 | **Assumption:** Phone number lookup (FR-05) uses a deterministic hash (e.g., HMAC-SHA-256) stored alongside the AES-256 ciphertext, enabling equality-based searches without decrypting every row. | Arch | Assumed |
| A-09 | **Assumption:** No uptime SLA percentage is specified in the user story. Standard business-hours availability is assumed; a formal SLA target will be defined before production launch. | BA / Ops | Open |
| A-10 | **Assumption:** Rescheduling always creates a new appointment record (with a back-reference to the original) rather than mutating the existing record, preserving an immutable booking audit trail. | BA | Assumed |
| A-11 | **Assumption:** A cancelled appointment's slot becomes available immediately with no hold or cooldown period. | BA | Assumed |
| A-12 | **Assumption:** The frontend is a single-page application served as a static build that communicates with the backend exclusively via a REST API. | Arch | Assumed |
