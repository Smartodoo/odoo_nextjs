# Slice 6: Marketing Site + Contact Form — Implementation Plan

**Date:** 2026-09-15  
**Spec reference:** `docs/superpowers/specs/2026-08-02-marketing-site-contact-design.md`  
**Scope locked:** Yes. Forum, i18n, profiles descoped per spec §2 and reconciliation §2.  
**Test exit gate:** Odoo unit suite + Playwright e2e full green, bugs found fixed.

---

## Phase A: Odoo Model & Block Type (Critical Path)

**Duration:** 1–2 days  
**Parallelizable:** No — block type must be defined before any other work can reference it.

### A1. Add `contact_form` to block library

**Files:**  
- `odoo-addon/website_api/utils/blocks.py` (authoritative)
- `nextjs-app/lib/blocks.ts` (fail-closed twin)

**Tasks:**
1. Append `contact_form` to `BLOCKS` dict in `blocks.py`:
   ```python
   'contact_form': _object({
       'title': _string(200, required=False),
       'text':  _string(500, required=False),
   }),
   ```
2. Run `validate_content` unit test to confirm unknown blocks still reject.
3. Mirror in `lib/blocks.ts` with Zod schema (`.nullish().transform()`).
4. Add length-measurement unit test (`[...value].length` for UTF-16 parity).

**Exit criterion:** Both twins render an unknown block type as nothing; `contact_form` validates and passes through.

---

## Phase B: Odoo Endpoint (Critical Path)

**Duration:** 2–3 days  
**Parallelizable:** No — tests depend on the model.

### B1. Create `website_api.submission_throttle` model

**File:** `odoo-addon/website_api/models/submission_throttle.py` (new)

**Schema:**
```python
class SubmissionThrottle(models.Model):
    _name = 'website_api.submission_throttle'
    _order = 'id desc'
    
    ip_hash = fields.Char(index=True, readonly=True)
    submission_count = fields.Integer(default=0, readonly=True)
    last_submission = fields.Datetime(readonly=True)
    create_date = fields.Datetime(auto_now_add=True, readonly=True)
```

**Partial unique index (on `ip_hash` WHERE state='active')**:  
Apply in `_init()` using `tools.create_index()` to ensure only one active throttle record per IP hash.

**Methods:**
- `_hash_ip(remote_addr, salt)` — salted HMAC, never raw IP storage.
- `check_throttle(remote_addr) → bool` — returns True if under limit (5/hour), False if locked.
  - Own cursor (REPEATABLE READ safe).
  - `INSERT ... ON CONFLICT DO NOTHING` pattern (atomic, race-safe).
  - Flush before raw SQL.
  - Returns fail-open if throttle table unreachable.

**Exit criterion:** Unit tests pass:
- `test_throttle_accepts_under_limit` — submissions 1-5 succeed.
- `test_throttle_locks_at_sixth` — submission 6 locks within the hour.
- `test_throttle_releases_after_hour` — submission after 1h+ succeeds.
- `test_own_cursor_isolation` — throttle state visible on own cursor, hidden from parallel requests until commit (regression test using `threading.Thread`).
- `test_fail_open` — if check raises, lead is still created.

---

### B2. Create `POST /api/v1/contact` endpoint

**File:** `odoo-addon/website_api/controllers/contact.py` (new)

**Signature:**
```python
@http.route('/api/v1/contact', type='http', auth='public', csrf=False, methods=['POST'])
@api_endpoint()
def contact_post(self, **kwargs):
```

**Validation (before side effects):**
- `name` — required, 1–100 chars (UTF-16 parity).
- `email` — required, ≤254, regex `^[^@\s]+@[^@\s]+\.[^@\s]+$`.
- `phone` — optional, ≤40.
- `company` — optional, ≤100.
- `subject` — required, 1–200.
- `message` — required, 1–5000.

**Rejection responses (non-uniform by design):**
- **Field validation** → `422 invalid_field` with field name.
- **Honeypot filled** → `200 {ok: true}` (no lead created, logged WARNING).
- **Throttle exceeded** → `429 rate_limited` with fallback email address (named in body).
- **Link cap** (>3 URLs in message) → `422 invalid_field` (subject: "message").
- **Dedup** (same email + subject in last 10 min) → `200 {ok: true}` (no second lead, success is truthful).

**Side effects (if all checks pass):**
1. Honeypot check — reject if filled.
2. Throttle check — reject if locked.
3. Link cap — count URLs in message body.
4. Dedup check — look for `(email, subject)` in last 10 min.
5. **Write `crm.lead` under `sudo()`:**
   - `name` ← subject
   - `contact_name` ← name
   - `email_from` ← email
   - `phone` ← phone
   - `partner_name` ← company
   - `description` ← message
   - **`type` — resolved explicitly (§B3, not field default).**

6. Answer `{data: {ok: true}}` with `Cache-Control: private, no-store`.
7. No record id in response.

**Exit criterion:** Endpoint unit tests:
- `test_valid_submission` — 200 ok: true.
- `test_missing_required_field` — 422 per field.
- `test_email_invalid` — 422 for malformed email.
- `test_message_link_cap` — 422 if >3 URLs.
- `test_honeypot_rejection` — 200 ok: true, no lead, WARNING logged.
- `test_throttle_rejection` — 429 rate_limited with email.
- `test_dedup_success` — 200, no second lead.
- `test_sudo_write` — crm.lead created (all fields mapped correctly).
- `test_response_envelope_shape` — error envelope structure.

---

### B3. Resolve `crm.lead.type` from database config

**Location:** Inside `contact_post()` before `sudo().create()`.

**Logic:**
```python
# Check if Leads feature is enabled in database config.
has_leads_enabled = self.env['ir.config_parameter'].sudo().get_param(
    'website_api.crm_leads_enabled',
    default=self._check_crm_leads_feature_enabled()
)
lead_type = 'lead' if has_leads_enabled else 'opportunity'
```

**Helper method** (in model or controller):
```python
def _check_crm_leads_feature_enabled(self):
    """Check if crm.group_use_lead is in base.group_user's implied closure."""
    base_group = self.env.ref('base.group_user', raise_if_not_found=False)
    crm_group = self.env.ref('crm.group_use_lead', raise_if_not_found=False)
    return crm_group and crm_group in base_group.implied_ids
```

**Rationale:** `env.user` under `sudo()` is OdooBot, not the visitor. Field-default logic that reads `env.user` groups will ask "does the superuser have the group?" — the wrong question. Database-level configuration (implied groups) is the correct oracle.

**Exit criterion:** Unit test:
- `test_crm_lead_type_with_feature_enabled` — creates lead.
- `test_crm_lead_type_with_feature_disabled` — creates opportunity, **both cases verify the record is actually visible in the pipeline** (the failure mode that loses enquiries silently).

---

### B4. Add `crm` to manifest dependencies

**File:** `odoo-addon/website_api/__manifest__.py`

**Change:**
```python
'depends': ['base', 'website', 'website_api', ..., 'crm'],
```

**Rationale:** This addon installs `crm` on next `-u website_api`. The database currently has `crm` uninstalled (verified 2026-08-02).

**Note:** **NOT** `website_crm` — that module ships its own `/website/form/` endpoint, an uncontrolled secondary path. This project owns the endpoint.

---

### B5. Unit test gate for Phase B

**Coverage:**
- Throttle model (isolation, race, fail-open).
- Endpoint validation (all 6 fields).
- Honeypot (rejection + no lead + WARNING log).
- Dedup (success without second lead).
- Link cap.
- `crm.lead.type` resolution (both feature states, visibility assertion).
- Response envelopes (uniform error shape, non-uniform rejection reasons).

**Command:**
```bash
cd /Users/hacenemeziani/Documents/github/odoo19
python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```

**Exit criterion:** All tests pass, zero failures. Bugs found are fixed before moving to Phase C.

---

## Phase C: Frontend Components

**Duration:** 1–2 days  
**Parallelizable:** Yes (can start once Phase A block type is complete; Phase B endpoint can run in parallel).

### C1. Server component: `ContactForm.tsx`

**File:** `nextjs-app/components/blocks/ContactForm.tsx` (new)

**Props:**
```typescript
export interface ContactFormBlockProps {
  title?: string;
  text?: string;
}
```

**Responsibilities:**
- Render authored title and text (if present).
- Pass block config to client island.
- Use theme CSS variables (`.py-section`, `.text-title`, etc.).

**No hardcoded `neutral-*` classes** (see CLAUDE.md editorial rule).

**Exit criterion:** Component renders without errors, theme variables applied.

---

### C2. Client island: `ContactFormIsland.tsx`

**File:** `nextjs-app/components/blocks/ContactFormIsland.tsx` (new)

**Responsibilities:**
- Form state management (6 fields + honeypot + submission state).
- Honeypot field: **CSS-hidden, NOT `type="hidden"`** — must be `aria-hidden="true"`, `tabindex="-1"`, `autocomplete="off"`, name that no autofill targets.
- Call `primeCsrf()` on mount (seed cookie).
- `POST /api/v1/contact` via `apiCall()`.
- **Single retry on `csrf_failed`** (built into `apiCall`).
- Handle non-uniform responses:
  - `200 ok: true` → show success message.
  - `422 invalid_field` → show field-specific error.
  - `429 rate_limited` → show message with fallback email.
  - `200 ok: true` (honeypot) → show success message (human user never sees this).
- **`useId()`** for field ids (page may have two blocks).
- **`useHydrated()`** to render client-side only.

**Form styling:**
- Use `.input-theme` / `.select-theme` utility classes (in `@layer components`, Tailwind v4).
- Submit button uses theme CSS variables.

**Exit criterion:** Island renders, form submits, responses handled.

---

### C3. Block registration

**File:** `nextjs-app/components/blocks/index.tsx`

**Add export:**
```typescript
export { ContactForm } from './ContactForm';
export { ContactFormIsland } from './ContactFormIsland';
```

**Register in block router** (wherever `Newsletter` is registered).

**Exit criterion:** Block type `'contact_form'` routes to component in Playwright tests.

---

## Phase D: Seeded Marketing Page

**Duration:** 1 day  
**Parallelizable:** Yes (can run in parallel with C).

### D1. Author and seed the marketing page

**Files:**  
- Create **`odoo-addon/website_api/data/marketing_page.xml`** (new)

**Content:**  
Idempotent seeding using `<function>` element **outside** any `noupdate="1"` block (runs on `-u`, not just install). Composed of 7 sections using existing block types:

1. **Hero + CTA** (`hero` block)
2. **3 intro tiles** (`feature_grid` block)
3. **About** (`image_text` block)
4. **Services — 6 tiles** (`feature_grid` block)
5. **Solutions — 4 items** (`feature_grid` or `columns`)
6. **Client logo wall** (`logo_strip` block)
7. **Contact form** (`contact_form` block)

**Slug:** `marketing` (or `home` if replacing the existing homepage; spec does not specify, assume new page).

**Content:** Original marketing copy written for this project (no third-party material from smartodoo.com audit — that site's copy is copyrighted and was audited reference-only, per spec §7).

**Exit criterion:** Page seeded idempotently, visible in frontend, sections render.

---

## Phase E: Playwright e2e Verification

**Duration:** 1–2 days  
**Parallelizable:** No — depends on Phases B–D.

### E1. Write e2e specs: `contact-form.spec.ts`

**File:** `nextjs-app/e2e/contact-form.spec.ts` (new)

**Specs:**

1. **`test_submit_valid_form`**
   - Fill all 6 fields with valid data.
   - Submit.
   - Assert 200 and success message.
   - Verify `crm.lead` created in Odoo via JSON-RPC fixture helper (never REST API).
   - Teardown: unlink created lead.

2. **`test_honeypot_rejection`**
   - Fill honeypot field.
   - Submit.
   - Assert 200 (fake success).
   - Verify NO lead in Odoo.
   - Honeypot user never sees the error.

3. **`test_field_validation`**
   - Missing `name` → 422.
   - Missing `email` → 422.
   - Invalid email → 422.
   - Long message (>5000 chars) → 422.
   - Verify field names in error response.

4. **`test_throttle_and_429_fallback`**
   - Submit 5 valid forms from same IP (5 successful).
   - 6th submission → 429 rate_limited with fallback email.
   - Verify fallback email is present in response.

5. **`test_link_cap`**
   - Message with >3 URLs → 422 invalid_field (subject: "message").
   - Message with ≤3 URLs → 200 ok.

6. **`test_dedup_success`**
   - Submit (email, subject) → 200, lead created.
   - Resubmit same (email, subject) within 10 min → 200, no second lead.
   - Verify only ONE lead exists in Odoo.

7. **`test_csrf_retry`**
   - Clear CSRF cookie.
   - Submit → 403 csrf_failed → `apiCall` retries → 200.

**Fixtures:**
- `odoo` fixture (JSON-RPC connection to verify leads).
- `drainRevalidationOutbox(odoo)` for any content mutations.

**Exit criterion:** All 7 specs pass. Bugs found are fixed.

---

## Phase F: Deploy & Runbook Updates

**Duration:** 1 day  
**Parallelizable:** Yes (can run in parallel with E).

### F1. Update `deploy/RUNBOOK.md`

**Add to prerequisites list (§1):**
- **`proxy_mode = True` in Odoo config when behind Nginx.** Without it `request.httprequest.remote_addr` reports `127.0.0.1` for all requests, the entire internet lands in one throttle bucket, and the contact form locks globally after 5 submissions. Hard prerequisite, rank with chart of accounts and `preview_secret`.

**Add to deployment checklist (§3 or equivalent):**
- Ensure `crm` module is installed (happens on next `-u website_api`).
- Set `proxy_mode = True` in `odoo.conf` if running behind Nginx.

### F2. Nginx config example update

**File:** `deploy/nginx.conf.example` (if needed)

**Verify:** `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` is present so Odoo sees real client IPs.

---

## Critical Path Summary

1. **Phase A** (block type) — 1–2 days.
2. **Phase B** (endpoint) — 2–3 days.
3. **Phase C** (frontend) — 1–2 days (can overlap with B).
4. **Phase D** (seeded page) — 1 day (can overlap).
5. **Phase E** (e2e) — 1–2 days (depends on B–D).
6. **Phase F** (deploy) — 1 day (can overlap).

**Total:** ~5–8 days, assuming no major bugs.

---

## Test Verification Gates (Exit Criteria)

### Phase B Exit Gate
```bash
cd /Users/hacenemeziani/Documents/github/odoo19
python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
- **All unit tests green** (throttle, endpoint, crm.lead.type, responses).
- **Bugs found → fixed before Phase C starts.**

### Phase E Exit Gate
```bash
cd nextjs-app && npm run test:e2e
```
- **All e2e specs green** (7 specs covering submission, honeypot, validation, throttle, dedup, CSRF retry).
- **Bugs found → fixed.**
- **Teardown completes without error** (leads unlinked).

### Phase F Exit Gate
- Runbook updated.
- Nginx config verified.

---

## Scope Tracking (Out of Scope, Documented)

**In Reconciliation §2 (fail-open) and §3 (crm not website_crm):**
- Forum, user profiles, badges — descoped per spec §2.
- i18n (FR/EN) — descoped per spec §10.
- CAPTCHA — held in reserve (§5).
- **Separate task:** Fix `NewsletterIsland.tsx`'s hardcoded `border-neutral-300` / `focus:border-neutral-900` to use theme CSS variables (violates editorial rule §6). Track separately; out of scope for this slice.

---

## Notes

- **Contact form is authored content, not hardcoded logic.** The endpoint surface (form fields) is fixed in code; the page layout and surrounding copy come from the composed block.
- **Spam control is multi-layer and fails open.** False positives (lost customers) cost more than false negatives (spam).
- **`sudo()` is narrow and justified.** Public user has no ACL on `crm`; only validated scalars land on a fresh record. Reuse of the newsletter endpoint's justification.
- **Twin validators (`blocks.py` / `blocks.ts`) stay in sync.** Unknown blocks rejected on write, rendered as nothing on read.
- **`proxy_mode = True` is non-negotiable.** Without it, the throttle becomes a self-inflicted DoS after 5 submissions globally.
