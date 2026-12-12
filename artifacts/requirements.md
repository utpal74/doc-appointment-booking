# Doctor Appointment Booking — Requirements

**Version:** 1.0
**Date:** 2026-10-14
**Status:** Draft

---

## 1. Overview

HealthCare Clinic operates a single branch where patients telephone in to arrange visits. A browser-based application enables clinic receptionists — the only authenticated users — to book, look up, cancel, and reschedule patient appointments in real time. After every booking change the patient automatically receives an SMS confirmation containing the doctor, date, time, and appointment ID, so there is no need for patients to register or use any app.

---

## 2. Actors

| Actor | Role |
|---|---|
| Receptionist | Authenticated clinic staff member who operates the booking application on behalf of patients |
| Patient | Person who telephones the clinic; receives SMS confirmations; never logs in |
| SMS Provider | Twilio — external service that delivers SMS to patients |

---

## 3. Functional Requirements

### 3.1 Authentication and Session

#### FR-01 — Receptionist Login
- The system shall present a login form that accepts a username and password.
- On successful authentication the receptionist is granted an active session.
- Sessions shall expire after a configurable period of inactivity.
- Only authenticated receptionists may access any booking functionality.

#### FR-02 — Receptionist Logout
- An authenticated receptionist can explicitly log out; the session is invalidated immediately.

---

### 3.2 Department and Doctor Configuration

#### FR-03 — Configurable Department and Doctor List
- The list of departments and their associated doctors shall be maintained in configuration (e.g., database seed or environment-backed config), not hardcoded in source code.
- Adding, removing, or renaming a department or doctor shall require no code change and no application restart beyond a data update.
- Initial configuration: Cardiology (Dr. Arjun Mehta, Dr. Nisha Kapoor), General Medicine (Dr. Priya Sharma, Dr. Suresh Iyer), Bone Health / Orthopaedics (Dr. Rajesh Patel, Dr. Ananya Bose).

#### FR-04 — List Departments
- The booking form shall present all active departments retrieved from the data store.

#### FR-05 — List Doctors by Department
- After a department is selected, the booking form shall present all active doctors in that department.
- The receptionist may also leave doctor selection empty to have the system choose automatically (see FR-08).

---

### 3.3 Appointment Booking

#### FR-06 — Capture Patient Details
- The receptionist shall enter the patient's full name (free-text, required).
- The receptionist shall enter the patient's mobile number: exactly 10 digits, Indian format (required).
- The system shall validate that the mobile number is exactly 10 numeric digits.

#### FR-07 — Select Department and Doctor
- The receptionist shall select a department (required).
- The receptionist may optionally select a specific doctor from the chosen department.
- If no doctor is selected, the system shall choose one at random from the available doctors in that department who have free slots on the requested date.

#### FR-08 — Assign a Slot
- Each appointment occupies exactly one 30-minute slot.
- Valid slots run from 10:00 to 18:30 (18 slots per doctor per day), Monday through Saturday only.
- Booking on a Sunday shall be rejected with a clear error message.
- If the receptionist does not specify a slot, the system shall assign a random free slot for the chosen (or auto-assigned) doctor on the requested date.
- The receptionist may optionally choose a specific available slot from a displayed list of free slots.

#### FR-09 — Prevent Double-Booking
- Once a slot is assigned it shall not be available to any other booking.
- The reservation shall be atomic (database-level locking or optimistic concurrency) so that two receptionists booking the same slot simultaneously results in exactly one success and one clear rejection.

#### FR-10 — Confirm Booking
- A successful booking shall generate a unique appointment ID (system-assigned).
- The appointment status shall be set to `CONFIRMED`.
- The receptionist shall see the full appointment details: appointment ID, patient name, mobile number, department, doctor, date, time, and status.

---

### 3.4 Appointment Lookup

#### FR-11 — Lookup by Appointment ID
- The receptionist can enter an appointment ID to retrieve the full appointment record.
- If no matching record exists the system shall display a clear "not found" message.

#### FR-12 — Lookup by Patient Phone Number
- The receptionist can enter a patient's 10-digit mobile number to retrieve all appointments associated with that number.
- Results shall be listed in reverse-chronological order.
- If no records exist for the number the system shall display a clear "not found" message.

---

### 3.5 Appointment Cancellation

#### FR-13 — Cancel an Appointment
- The receptionist can cancel any `CONFIRMED` appointment by appointment ID.
- On cancellation the appointment status shall change to `CANCELLED`.
- The previously occupied slot shall become immediately available for new bookings.
- Attempting to cancel an already-cancelled appointment shall be rejected with a clear error message.

---

### 3.6 Appointment Rescheduling

#### FR-14 — Reschedule an Appointment
- The receptionist can reschedule a `CONFIRMED` appointment by selecting a new available slot (optionally on a different date or for a different doctor).
- The old slot shall be freed atomically as the new slot is reserved.
- A new `CONFIRMED` appointment record shall be created for the new slot.
- The new appointment record shall store a reference back to the original appointment ID, maintaining a rescheduling audit trail.
- Attempting to reschedule a `CANCELLED` appointment shall be rejected with a clear error message.

---

### 3.7 SMS Notifications

#### FR-15 — SMS on Booking Confirmation
- After a successful booking the system shall send an SMS to the patient's mobile number.
- The message shall include: appointment ID, doctor name, department, date, and time.

#### FR-16 — SMS on Cancellation
- After a successful cancellation the system shall send an SMS to the patient's mobile number.
- The message shall include: appointment ID, cancellation confirmation, and clinic contact details.

#### FR-17 — SMS on Reschedule
- After a successful reschedule the system shall send an SMS to the patient's mobile number.
- The message shall include: new appointment ID, doctor name, department, new date, and new time.

#### FR-18 — Configurable SMS Templates
- SMS message templates shall be stored in configuration (environment variables or a database table), not hardcoded in source code.
- Editing a template shall require no code change and no application restart beyond a configuration update.

#### FR-19 — SMS Retry on Failure
- If an SMS send fails, the system shall automatically retry at least 3 times before marking the send as permanently failed.
- Retry attempts shall use a delay strategy (e.g., exponential back-off) to avoid overwhelming the provider.

#### FR-20 — Failed SMS Visibility
- Any SMS that remains undelivered after all retry attempts shall be surfaced to the receptionist in the application (e.g., a visible alert or a failed-notifications panel), so manual follow-up is possible.

---

## 4. Non-Functional Requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-01 | Performance | A booking operation (slot assignment + record creation) shall complete in under 3 seconds under normal load. |
| NFR-02 | Performance | A slot availability lookup shall return results in under 1 second under normal load. |
| NFR-03 | Usability | An untrained receptionist shall be able to complete a new booking within 2 minutes of receiving patient details over the phone. |
| NFR-04 | Scalability | The system shall support at least 10 receptionists working concurrently without degradation below the performance thresholds above. |
| NFR-05 | Scalability | The system shall support at least 500 appointment operations (create, cancel, reschedule) per day. |
| NFR-06 | Data Privacy | Patient mobile numbers shall be encrypted at rest using AES-256 encryption at the application layer. |
| NFR-07 | Data Privacy | Patient mobile numbers shall never be written to application logs, error messages, metrics, or traces in plain text. |
| NFR-08 | Data Privacy | Only the patient's mobile number (no other patient data) shall be transmitted to the SMS provider (Twilio). |
| NFR-09 | Compliance | All personal data handling shall comply with India's Digital Personal Data Protection Act, 2023 (DPDPA). |
| NFR-10 | Security | Receptionist credentials and encryption keys shall be stored in environment configuration only, never in source code, migration SQL, or test fixtures. |
| NFR-11 | Security | All API responses shall expose only the fields required by the client; full database or request objects shall never be serialised into responses or logs. |
| NFR-12 | Reliability | Failed SMS notifications shall be retried at least 3 times before final failure, as specified in FR-19. |
| NFR-13 | Technology Stack | Frontend: React with Tailwind CSS. Backend: Node.js with Express. ORM: Prisma. Database: PostgreSQL. SMS: Twilio. Tests: Jest. |

---

## 5. Out of Scope

- Patient self-service booking (web portal, mobile app, or any channel not mediated by a receptionist)
- Payment processing or insurance management
- Medical records, clinical notes, or health history
- Multi-branch operation
- Doctor portal (doctors do not log in or manage their own schedules)
- IVR, voice bots, or telephony integration
- WhatsApp, email, or push notification channels
- Appointment reminders (only transactional booking-event SMS is in scope)
- Patient registration or patient accounts

---

## 6. Open Questions / Assumptions

| # | Question / Assumption | Owner | Status |
|---|---|---|---|
| A-01 | **Assumption:** Receptionist accounts are created and managed by a system administrator outside this application (e.g., direct database entry or a future admin panel). No self-registration UI is required for v1. | BA | Assumed |
| A-02 | **Assumption:** "Configurable without a code change" means values are stored in the database (seed data) or in environment variables, and the application reads them at runtime. A data migration or environment variable update is acceptable; a redeployment is not required. | BA | Assumed |
| A-03 | **Assumption:** SMS templates use named placeholders (e.g., `{{appointmentId}}`, `{{doctorName}}`) resolved at send time. The template storage mechanism (env var vs. DB table) is an architecture decision for Stage 2. | BA | Assumed |
| A-04 | **Assumption:** "Indian 10-digit mobile number" means a number matching the regex `^[6-9]\d{9}$` (starts with 6–9, followed by 9 digits). Validation rejects numbers outside this pattern. | BA | Assumed |
| A-05 | **Assumption:** The phone-number encryption key is a single symmetric key managed via environment configuration. Key rotation procedures are out of scope for v1. | BA | Assumed |
| A-06 | **Assumption:** Rescheduling creates a new appointment record and links it to the previous one; the old record is not mutated beyond freeing its slot. The lookup endpoint returns the full chain for audit purposes. | BA | Assumed |
| A-07 | **Assumption:** "Random free slot" means uniformly random across all available 30-minute slots for the given doctor on the given date. The system does not apply priority, preference, or clustering logic. | BA | Assumed |
| A-08 | **Open Question:** What is the data-retention period for appointment records and patient phone numbers under DPDPA obligations? Deletion/anonymisation policy is undefined. | Clinic/Legal | Open |
| A-09 | **Open Question:** Should the receptionist be able to search across all appointments (e.g., by date range or doctor) in addition to the specified lookup modes (by ID and by phone)? Not explicitly in scope, but may be needed for daily operations. | Product Owner | Open |
| A-10 | **Open Question:** Are there blackout dates (public holidays) beyond the Sunday-only restriction, or is the calendar purely Monday–Saturday throughout the year? | Clinic | Open |
| A-11 | **Open Question:** Should a cancelled appointment's slot become available for re-booking immediately, or is there a cooling-off period? | Clinic | Open |
| A-12 | **Assumption:** Concurrent double-booking prevention is implemented via a database-level unique constraint or a `SELECT … FOR UPDATE` lock on the slot row, not by application-layer checks alone. | BA | Assumed |

---

## 7. Requirements Traceability — Acceptance Criteria Mapping

| Acceptance Criterion (from User Story) | Functional Requirements |
|---|---|
| AC-1: Booking — patient name, 10-digit mobile, department, optional doctor; random doctor if none chosen | FR-06, FR-07, FR-08 |
| AC-2: Slots — 30-min, 10:00–18:30 Mon–Sat, no Sunday, random or receptionist-chosen, no double-booking | FR-08, FR-09 |
| AC-3: Confirmation — unique appointment ID, status CONFIRMED, full details shown | FR-10 |
| AC-4: Lookup — by appointment ID or patient phone number | FR-11, FR-12 |
| AC-5: Cancellation — status CANCELLED, slot freed | FR-13 |
| AC-6: Rescheduling — old slot freed, new CONFIRMED record, links to original | FR-14 |
| AC-7: SMS — sent on every booking change, editable templates, ≥3 retries, failed sends surfaced | FR-15, FR-16, FR-17, FR-18, FR-19, FR-20 |
| NFR: Booking < 3 s, slot lookup < 1 s | NFR-01, NFR-02 |
| NFR: Untrained receptionist completes booking < 2 min | NFR-03 |
| NFR: Phone encrypted AES-256 at rest, never logged | NFR-06, NFR-07 |
| NFR: Only phone number shared with SMS provider | NFR-08 |
| NFR: ≥10 concurrent receptionists, 500 appointments/day | NFR-04, NFR-05 |
| NFR: DPDPA 2023 compliance | NFR-09 |
