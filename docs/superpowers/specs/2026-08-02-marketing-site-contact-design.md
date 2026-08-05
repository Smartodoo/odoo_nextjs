# Marketing Site + Contact Form — Design

**Date:** 2026-08-02
**Status:** Approved design, not yet planned.
**Depends on:** Slices 0–5b and the themes slice (composer, `block_page` draft/publish,
outbox revalidation, editor guard, theme tokens).

## 1. Goal

Stand up an Odoo-partner marketing site on the existing stack — a composed
marketing page plus a working contact form that lands enquiries in the Odoo CRM
pipeline.

Scope was set by auditing a real Odoo-partner site (`smartodoo.com`, audited
2026-08-02). The audit is the evidence base for §2; its raw output lives outside
the repo (structural inventory only — the site's `robots.txt` signals
`ai-train=no, use=reference`, so no body copy was mirrored).

## 2. Scope

### In

1. A **composed marketing page**, authored through the existing composer.
2. A **contact form** — a new `contact_form` block plus one public write endpoint
   creating `crm.lead`.
3. **Spam control** proportionate to a public write route onto the sales pipeline.

### Out, and why

| Excluded | Reason |
|---|---|
| **Forum** (`website_forum` — Q&A, answers, comments, votes, karma, tags, badges) | ~70% of the reference site's page count and ~90% of the build effort. Karma gating is an authorization model that would have to live in Odoo record rules; it is also the only write-heavy anonymous-adjacent surface in the reference, dragging in spam, moderation and rate-limiting as a second front. Explicitly descoped by the product owner. |
| **User profiles / ranks / badges** (`website_profile`) | Exists only to serve the forum. |
| **i18n (FR/EN)** | Explicitly descoped for now. See §10 — this is the one exclusion that gets *more* expensive with delay, and the reason is recorded there rather than buried. |

### What the audit established

The reference site's marketing surface is three pages — home, contact, and Odoo's
stock `/website/info`. Its home page is a single anchor-scrolled document. Every
one of its sections maps onto a block this project already ships:

| Section | Existing block |
|---|---|
| Hero + CTA | `hero` |
| 3 intro tiles | `feature_grid` |
| About (text + image) | `image_text` |
| Services — 6 tiles | `feature_grid` |
| Solutions — 4 items | `feature_grid` or `columns` |
| Client logo wall | `logo_strip` |
| Closing CTA | `cta` |

**The marketing page is therefore authoring, not engineering.** No new block type
is required for it. The entire engineering surface of this slice is the contact
form.

## 3. The `contact_form` block

A 14th typed block, added to both twins — `utils/blocks.py` (authoritative on
write) and `nextjs-app/lib/blocks.ts` (fail-closed on read):

```python
'contact_form': _object({
    'title': _string(200, required=False),
    'text':  _string(500, required=False),
}),
```

This does **not** reopen the "closed set of 13 blocks" decision. That decision
rules out a *free-form builder* shipping author-defined markup. A fourteenth
strictly-typed block is a closed set of fourteen, which is the extension path the
design anticipated.

**The six form fields are fixed in code, not authored:** `name`, `email`, `phone`,
`company`, `subject`, `message` — the field set the reference site posts. Authors
choose the surrounding copy and nothing else. If an author could define fields,
the endpoint could no longer validate statically, and a public write route
accepting author-defined keys is an open write surface onto `crm.lead`.

Twin-parity rules carry over unchanged: `lib/blocks.ts` measures string length
with `[...value].length`, because Python `len()` counts code points where JS
`.length` counts UTF-16 units, and a block that fails validation on the read side
does not error — it silently vanishes from the page.

## 4. The endpoint

`POST /api/v1/contact` — `type='http'`, `auth='public'`, `csrf=False` plus
`@api_endpoint()`, matching `controllers/newsletter.py`. Never `type='json'`.

| Field | Rule |
|---|---|
| `name` | required, 1–100 |
| `email` | required, ≤254, structural regex (`^[^@\s]+@[^@\s]+\.[^@\s]+$`) |
| `phone` | optional, ≤40 |
| `company` | optional, ≤100 |
| `subject` | required, 1–200 |
| `message` | required, 1–5000 |

The email regex stays deliberately loose, for the reason already documented on
the newsletter route: `%` and `_` are legal in local parts and an over-clever
pattern rejects real addresses.

Writes one `crm.lead` under `sudo()`: `name` ← subject, `contact_name` ← name,
`email_from`, `phone`, `partner_name` ← company, `description` ← message.

**`type` must be set explicitly — never left to the field default.** Verified
against the Odoo 19 source: `crm.lead.type` defaults to
`'lead' if self.env.user.has_group('crm.group_use_lead') else 'opportunity'`
(`crm/models/crm_lead.py:125`). Under `sudo()` `env.user` is OdooBot, not the
visitor, so that default asks whether *the superuser* has the group — which is not
the question, and `has_group` resolves real transitive membership rather than
returning True for the superuser (`base/models/res_users.py:1085-1096`). A lead
created with the wrong `type` while the database has the Leads feature disabled
does not appear in the pipeline at all: the enquiry is silently lost.

The feature toggle is an implied group — `group_use_lead = fields.Boolean(...,
implied_group='crm.group_use_lead')` (`crm/models/res_config_settings.py:14`) — so
the correct test is a database-configuration read, not a user-membership read:
whether `crm.group_use_lead` is in `base.group_user`'s implied closure. That is an
infrastructure read of the kind the architecture permits under `sudo()`, in the
same class as `ir.config_parameter`. Resolve `type` to `'lead'` when the feature
is enabled and `'opportunity'` when it is not, mirroring
`website_crm/models/crm_lead.py:56-58` without depending on that module.

**The `sudo()` justification is narrow and must stay true.** The public user has
no ACL on `crm`, and nothing user-controlled reaches a domain, an id, or a field
set — only validated scalars land on a freshly created record. That is the entire
reason it is safe, and it is the same justification the newsletter route earns.
It is not a general licence to `sudo()` in this controller.

Answers `{data: {ok: true}}` with `Cache-Control: private, no-store`. **No record
id in the response** — CRM ids are sequential and are not the visitor's business.

Errors use the standard envelope. The response for a rejection is **not uniform**,
and the differences are deliberate:

| Rejection | Response | Why |
|---|---|---|
| Field validation, link cap | `422 invalid_field` | A human made a correctable mistake and needs to know which. |
| Throttle exceeded | `429 rate_limited`, naming an email address to write to instead | A human who hits the limit must not be left resubmitting into a void. |
| Honeypot filled | `200 {ok: true}`, **no lead created**, logged at WARNING | The only actor that can trigger this is a bot, and a bot that learns which field betrayed it simply stops filling it. This is the one case where a truthful error would make the control weaker. |

The honeypot's fake success is the single deliberate exception to answering
truthfully, and it is safe precisely because a correctly-built honeypot (§5) is
unreachable by a human. If it ever fires for real users, the WARNING log is how
that becomes visible.

### Manifest

`crm` joins `depends` in `__manifest__.py`. Verified 2026-08-02: in the
`odoo_nextjs` database `crm` and `website_crm` are both **uninstalled**, so this
installs a full application on the next `-u website_api`. `website_crm` itself is
*not* required — this project owns the endpoint and does not use Odoo's
`/website/form/` handler.

## 5. Spam control

### Principle

**A false positive costs more than a false negative.** A rejected enquiry is a
lost customer; accepted spam is filterable noise. Every layer is tuned to let
humans through, and the stack **fails open** — if the throttle table is
unreachable or its check raises, the lead is accepted.

This is a deliberate inversion of `utils/hmac_guard.py`, which fails **closed** on
an unset secret. That is correct there because it guards money. Do not "fix" the
inconsistency in the wrong direction.

### Layers

**0. Nginx `limit_req`.** The volumetric front line, copying the existing
`website_api_auth` zone in `deploy/nginx.conf.example`. Phase C has never executed
on a real host, so **this layer is absent in development** and the app-layer
throttle must not be designed assuming it exists.

**1. Honeypot.** A decoy field bots fill and humans never see. It must *not* be
`type="hidden"` — bots skip those; it has to be a real-looking field hidden in
CSS. It must carry `aria-hidden="true"`, `tabindex="-1"`, `autocomplete="off"`
and a name no autofill heuristic targets. Getting this wrong builds a trap that
silently rejects screen-reader users and password-manager users, which is exactly
the false positive this design exists to avoid.

**2. Per-source throttle.** A new model `website_api.submission_throttle`, keyed
on a salted HMAC of the client IP. Raw IPs are never stored — the throttle works
identically on a hash and retaining visitor IPs is PII with no purpose here.

A *sibling* of `website_api.login_attempt`, not a reuse of it: that table counts
failures and clears on success, which is the wrong semantics for counting accepted
submissions in a rolling window.

It inherits all three documented throttle constraints verbatim:

- **Its own cursor per operation.** Odoo connects `ISOLATION_LEVEL_REPEATABLE_READ`,
  so a read on the caller's cursor sees a request-start snapshot and misses
  commits from other workers — measured on the login throttle, where moving
  `is_locked` to the caller's cursor fails the lock test outright.
- **`INSERT ... ON CONFLICT DO NOTHING`**, never search-then-create: two workers
  pass the Python check simultaneously and the `IntegrityError` poisons a request
  transaction.
- **`flush_model()` before any raw SQL**, which does not see buffered ORM writes.

Limit: **5 submissions per hour per source** — deliberately loose, because a
shared corporate NAT may legitimately send several. Exceeding it returns a real
**429 naming an email address to write to directly**, not a silent drop.
Shadow-banning is better against bots but leaves a human resubmitting into a void.

**3. Link cap.** Reject a message body containing more than 3 URLs. Cheap, and
catches most SEO spam. Script- or language-based heuristics are explicitly
excluded — for a business operating across Algeria and Qatar, "looks non-Latin" is
both wrong and discriminatory.

**4. Deduplication.** The same `(email, subject)` within 10 minutes returns
success without creating a second lead. Unlike the newsletter route, a genuine
success response leaks nothing here: the sender already knows they submitted.

### Not doing: CAPTCHA

Held in reserve, not shipped. It puts a third-party script on an otherwise fully
server-rendered page, sends visitor data to that third party, and carries an
accessibility cost. If spam materialises past the layers above, Cloudflare
Turnstile is the least-bad option.

### Observability

Every rejection logs at WARNING with the request id, through the existing
`RequestIdFilter`. This is what makes automated blocking safe on a revenue funnel:
a misfiring throttle becomes visible rather than being inferred from a quiet
quarter.

### Accepted limit

None of this stops a determined attacker sending one submission per source
address. That is the residual risk Turnstile is held in reserve for, and it is
accepted rather than mitigated.

## 6. Frontend

`components/blocks/ContactForm.tsx` (server, renders authored copy) plus
`ContactFormIsland.tsx` (client, performs the POST), registered in
`components/blocks/index.tsx` — the same split as `Newsletter.tsx` /
`NewsletterIsland.tsx`.

Reuses `primeCsrf()`, `apiCall`, `useHydrated` and `useId`. `apiCall`'s single
retry on `csrf_failed` already covers the first-touch cookie seed race, and
`useId` matters because a page may legitimately carry two of these blocks.

**Styling uses theme CSS variables, never hardcoded `neutral-*` classes.**
`NewsletterIsland.tsx` currently hardcodes `border-neutral-300` /
`focus:border-neutral-900`, which the themes work forbids on themed surfaces — on
a dark palette that input renders near-invisible. That is a real latent bug, but
fixing it is **out of scope here** and tracked separately; this slice must simply
not copy it.

## 7. The seeded page

A composed marketing page seeded idempotently the same way the existing homepage
is (`data/pages.xml`, a `<function>` element **outside** any `noupdate="1"` block,
because `post_init_hook` does not fire on `-u`).

Content is original marketing copy written for this project. The audited site's
copy is not reproduced — it is third-party copyrighted material, and the audit was
reference-scope by design.

## 8. Testing

**Odoo unit.** Field validation per rule (required, length, malformed email);
`crm.lead` written with the expected mapping; **`type` resolves correctly with the
Leads feature both enabled and disabled** — the disabled case must assert the lead
is actually visible in the pipeline, since that is the failure mode that loses
enquiries silently; honeypot rejection returns 200 with no lead created; throttle locks
at the 6th submission within the hour and releases after it; throttle uses its own
cursor (assert against a second connection, mirroring the login-throttle test);
dedup returns success without a second lead; link cap; **fail-open** — a raised
throttle check still creates the lead; envelope shape for 422 and 429.

**Guard non-vacuity.** Per the standing rule that a denial test which cannot fail
is worse than none: each rejection test must be mutation-checked — disable the
guard, confirm the test goes red. `HttpCase` shares one transaction and one ORM
cache with the request under test, so `self.env.invalidate_all()` before any
request whose assertion depends on access control.

**Playwright e2e.** Fill and submit → success state; honeypot filled → rejected;
verify the lead exists in Odoo via the JSON-RPC fixture helper, never through the
REST API under test. Teardown unlinks created leads. Specs that mutate published
content call `drainRevalidationOutbox(odoo)` rather than polling.

**Exit gate.** Full Odoo unit suite plus Playwright e2e green, and bugs found
fixed, before this slice is considered done.

## 9. Deploy prerequisites

Adds one to the list in `deploy/RUNBOOK.md`:

- **`proxy_mode = True` in the Odoo config when running behind Nginx.** Without
  it `request.httprequest.remote_addr` reports `127.0.0.1` for every request, the
  entire internet lands in one throttle bucket, and the contact form locks
  globally after five submissions. This is a hard prerequisite, ranking with the
  chart of accounts and `preview_secret`.

## 10. Out of scope (deliberate)

- **Forum, profiles, badges** — see §2.
- **i18n.** Descoped now, but recorded here because it is the one exclusion that
  gets more expensive with delay: it reaches into routing, both block-validator
  twins, the theme layer, the sitemap, and per-language slug redirects. The
  audited site demonstrates the specific trap — Odoo translates the *slug itself*
  (`/forum/aide-1` vs `/forum/help-1`), so i18n here is per-language slug
  resolution with `hreflang` pairing, not a prefix rewrite. Only `en_US` is active
  in the `odoo_nextjs` database as of 2026-08-02.
- **CAPTCHA** — §5.
- **Fixing `NewsletterIsland.tsx`'s hardcoded colours** — §6.
- **Odoo's `/website/form/` generic handler** — this project owns its endpoint.

## Reconciliation resolutions

Authoritative. These override contradictory body text above and elsewhere.

1. **The block library becomes a closed set of 14, not 13.** Every prior document
   describing it as "13 typed blocks" — `CLAUDE.md`, the Slice 4 spec, the roadmap
   decision log — is superseded on the count only. The *principle* (a closed,
   strictly-typed set; unknown types rejected on write and rendered as nothing) is
   unchanged, and the `blocks.py` / `blocks.ts` twin discipline applies to
   `contact_form` exactly as to the other thirteen.
2. **The contact endpoint fails open; `hmac_guard` fails closed.** Both are
   correct. The distinguishing question is what the guard protects: money fails
   closed, a marketing funnel fails open. Any future guard must answer that
   question explicitly rather than copying whichever neighbour it sits next to.
3. **`website_crm` is not a dependency; `crm` is.** The endpoint is this
   project's, not Odoo's `/website/form/`. Adding `website_crm` would install a
   second, uncontrolled route capable of writing leads — the same objection that
   rules out `payment_stripe` in Slice 3.
4. **The throttle keys on a hashed IP, and therefore hard-depends on
   `proxy_mode`.** §9 is a deploy prerequisite, not a recommendation; without it
   the feature is not merely degraded but globally self-denying.
5. **`crm.lead.type` is set explicitly, and derived from database configuration
   rather than user membership.** Field defaults computed from `self.env.user` are
   unsafe in any `sudo()` write path in this addon, because `env.user` there is
   OdooBot rather than the visitor. `crm.lead.type` is the instance of that
   general rule this slice hits; treat any other `env.user`-derived default the
   same way.
