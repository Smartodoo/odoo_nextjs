# Slice 0 — Foundation / Walking Skeleton — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove the entire Odoo↔Next.js contract end-to-end with the smallest vertical slice — session auth, response envelope, request context, ISR rendering, and post-commit revalidation — before any commerce logic exists.

**Architecture:** A custom Odoo 19 addon (`website_api`) exposes REST endpoints under `/api/v1/` using raw `http.Controller` + `request.make_json_response`. Auth is Odoo's **native session cookie** (no JWT): with `auth='public'`, a valid session means `request.env.user` is the real user and Odoo record rules apply automatically. Next.js 15 (App Router) renders pages via ISR and is invalidated by an Odoo **post-commit** webhook. Nginx serves both same-origin: `/api/v1/*` → Odoo, all other `/api/*` → Next.js.

**Tech Stack:** Odoo 19 (Python 3.12, PostgreSQL), Next.js 15 (TypeScript, App Router, Tailwind), Nginx.

**Spec:** [`docs/superpowers/specs/2026-07-31-slice-0-foundation-design.md`](../specs/2026-07-31-slice-0-foundation-design.md)

---

## Environment facts (verified 2026-07-31)

| Thing | Value |
|---|---|
| Workspace | `/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs` — **contains a space and `&`; always quote paths** |
| Odoo server | `/Users/hacenemeziani/Documents/github/odoo19` |
| Run Odoo | `python3 server/odoo-bin -c odoo.conf` (system Python 3.12 already has the deps; verified `--version` → `Odoo Server 19.0`) |
| Database | `odoo_nextjs` (configured in `odoo.conf`) |
| Addon path | `odoo.conf` already includes this workspace's `odoo-addon` |
| Node / npm | v25.5.0 / 11.8.0 |

**Verified Odoo 19 APIs used below** (do not substitute from memory):
- `request.make_json_response(data, headers=None, cookies=None, status=200)` — `server/odoo/http.py:2038`
- `env.cr.postcommit` is a `Callbacks` with `.add(fn)` and a `.data` dict — `server/odoo/tools/misc.py:1091`
- `user._is_public()` — `server/odoo/addons/base/models/res_users.py:1170`
- `env['website'].get_current_website()` — `server/addons/website/models/website.py:1346`
- `website.published.multi.mixin` — `server/addons/website/models/mixins.py:271`
- **Odoo 19 dropped `_sql_constraints`** — use `models.Constraint('unique(...)', 'msg')`, e.g. `server/addons/website/models/website.py:216`
- Exception hierarchy: `AccessError`, `MissingError`, `ValidationError`, `AccessDenied` **all subclass `UserError`** (`server/odoo/exceptions.py`) — so the error map MUST test subclasses before `UserError`.

### Commands you will reuse

Install / upgrade the module:
```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --stop-after-init
```

Run all module tests:
```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```

Run a single test:
```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestPages.test_published_page_returns_200 --stop-after-init
```

> Odoo prints `FAIL`/`ERROR` lines and a final summary; a passing run ends with `0 failed, 0 error(s)`.

---

## File structure

**Odoo addon** — `odoo-addon/website_api/`

| File | Responsibility |
|---|---|
| `__manifest__.py` | MODIFY — fix broken deps |
| `models/website_block.py` | REWRITE — `website_api.block_page` model + revalidation hooks |
| `models/jwt_token.py` | DELETE — dead under session auth |
| `utils/jwt.py` | DELETE — dead under session auth |
| `utils/response.py` | Envelope builders + exception→HTTP mapping (pure, unit-testable) |
| `utils/context.py` | Resolve/apply website + company context |
| `utils/revalidate.py` | `_register_revalidate()` — the ONE post-commit revalidation helper |
| `utils/auth_guard.py` | `@api_endpoint`, `@require_user`, CSRF double-submit + Origin check |
| `controllers/pages.py` | `GET /api/v1/pages/<slug>` |
| `controllers/me.py` | `GET /api/v1/me` |
| `security/ir.model.access.csv` | MODIFY — drop jwt rows, add block_page rows |
| `security/website_api_security.xml` | MODIFY — add draft-hiding `ir.rule` |
| `views/block_page_views.xml` | Backend form/list so an admin can author a page |
| `tests/test_utils.py` | Unit tests for the error map + revalidate dedup |
| `tests/test_pages.py` | HttpCase — page endpoint + draft denial |
| `tests/test_me.py` | HttpCase — session binding |

**Next.js** — `nextjs-app/`

| File | Responsibility |
|---|---|
| `lib/odoo.ts` | Server-side fetch to Odoo, forwards the session cookie |
| `components/blocks/index.tsx` | Block type → component registry |
| `components/blocks/{Hero,RichText,Columns}.tsx` | The three demo blocks |
| `app/[[...slug]]/page.tsx` | Optional catch-all ISR page renderer (also serves `/`) |
| `app/api/revalidate/route.ts` | Secret-authenticated revalidation receiver |

**Ops** — `deploy/nginx.conf.example`, `.gitignore`, `odoo.conf.example`

---

## Task 1: Repo hygiene — git, ignores, secret hygiene

**Files:**
- Create: `.gitignore`
- Create: `odoo.conf.example`

- [ ] **Step 1: Initialise the repository**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git init && git branch -M main
```

- [ ] **Step 2: Create `.gitignore`**

Create `.gitignore`:

```gitignore
# Secrets — the real Odoo config holds admin_passwd + DB password
odoo.conf
.env
.env.*
!.env.example

# Python
__pycache__/
*.py[cod]
*.egg-info/
.venv/

# Node / Next.js
node_modules/
.next/
out/
next-env.d.ts

# Odoo runtime
data_dir/
*.log

# OS
.DS_Store
```

- [ ] **Step 3: Create `odoo.conf.example`**

Create `odoo.conf.example` (placeholders only — never commit real secrets):

```ini
[options]
db_host = localhost
db_port = 5432
db_user = REPLACE_ME
db_password = REPLACE_ME
db_name = odoo_nextjs
http_port = 8069
addons_path = /path/to/odoo19/addons,/path/to/odoo19/server/addons,/path/to/odoo_nextjs/odoo-addon
admin_passwd = REPLACE_ME
list_db = True
workers = 0
dev_mode = reload,xml
proxy_mode = True
```

- [ ] **Step 4: Verify no secret is staged**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git status --short && git diff --cached --name-only | grep -x "odoo.conf" && echo "SECRET LEAK" || echo "OK: real odoo.conf not staged"
```
Expected: prints `OK: real odoo.conf not staged`.

- [ ] **Step 5: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git commit -m "chore: initialise repo with gitignore, config example, and design specs"
```

---

## Task 2: Fix the manifest and purge JWT remnants

The scaffold does not install: it depends on `blog`, which is not a real Odoo module (it is `website_blog`). The JWT model is dead under session auth and its public ACL row is a security bug.

**Files:**
- Modify: `odoo-addon/website_api/__manifest__.py`
- Delete: `odoo-addon/website_api/models/jwt_token.py`, `odoo-addon/website_api/utils/jwt.py`
- Modify: `odoo-addon/website_api/models/__init__.py`, `utils/__init__.py`, `controllers/__init__.py`
- Modify: `odoo-addon/website_api/security/ir.model.access.csv`

- [ ] **Step 1: Prove the current state fails to install**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -i website_api --stop-after-init 2>&1 | tail -20
```
Expected: FAIL — an error naming the missing module `blog` (e.g. `module website_api: Unmet dependencies: blog`).

- [ ] **Step 2: Fix the manifest**

Replace `odoo-addon/website_api/__manifest__.py` entirely:

```python
{
    'name': 'Website API',
    'version': '19.0.1.0.0',
    'category': 'Website',
    'summary': 'REST API for Next.js frontend',
    # website_sale / website_event / website_blog pull in sale, event, website
    # and website_blog transitively. Depending on the website_* modules (not the
    # base ones) is deliberate: later slices reuse their cart/pricing flows
    # rather than reimplementing them.
    'depends': ['website_sale', 'website_event', 'website_blog'],
    'data': [
        'security/website_api_security.xml',
        'security/ir.model.access.csv',
        'views/block_page_views.xml',
    ],
    'installable': True,
    'license': 'LGPL-3',
}
```

- [ ] **Step 3: Delete the dead JWT files**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/odoo-addon/website_api" && rm -f models/jwt_token.py utils/jwt.py
```

- [ ] **Step 4: Rewrite the package import chains**

Replace `odoo-addon/website_api/models/__init__.py`:

```python
from . import website_block
```

Replace `odoo-addon/website_api/utils/__init__.py`:

```python
from . import response
```

Replace `odoo-addon/website_api/controllers/__init__.py` (later slices re-add their own controllers):

```python
from . import pages
```

> **Import chains grow incrementally.** Only import modules that already exist — Python executes these at module load, so importing a not-yet-created file makes the whole addon unimportable and breaks every later install/test step. `context`, `revalidate`, `auth_guard`, and `me` each add their own import line in the task that creates them (Tasks 5, 6, 7, 9). The final order in `utils/__init__.py` must be `response, context, revalidate, auth_guard`, because `auth_guard` imports from `context` and `response`.

- [ ] **Step 5: Delete the unused controller stubs**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/odoo-addon/website_api/controllers" && rm -f auth.py blog.py cart.py events.py forms.py menus.py products.py seo.py && ls
```
Expected: only `__init__.py` remains (plus `pages.py`/`me.py` once created).

- [ ] **Step 6: Rewrite the ACL file**

Replace `odoo-addon/website_api/security/ir.model.access.csv`:

```csv
id,name,model_id:id,group_id:id,perm_read,perm_write,perm_create,perm_unlink
access_block_page_admin,block.page.admin,model_website_api_block_page,base.group_system,1,1,1,1
access_block_page_editor,block.page.editor,model_website_api_block_page,website_api.group_website_api_editor,1,1,1,0
access_block_page_public,block.page.public,model_website_api_block_page,,1,0,0,0
```

The `jwt_token` rows are gone — including `access_jwt_token_public`, which granted **everyone** read on the token table.

- [ ] **Step 7: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "fix: correct manifest deps and remove dead JWT model with its public ACL"
```

> The module will not install until Task 3 creates the model and views the manifest references. That is expected; Task 3 ends with a green install.

---

## Task 3: The `block_page` model, security rule, and admin view

**Files:**
- Rewrite: `odoo-addon/website_api/models/website_block.py`
- Modify: `odoo-addon/website_api/security/website_api_security.xml`
- Create: `odoo-addon/website_api/views/block_page_views.xml`

- [ ] **Step 1: Write the model**

Replace `odoo-addon/website_api/models/website_block.py`:

```python
from odoo import fields, models


class BlockPage(models.Model):
    """A CMS page stored as an ordered array of typed blocks.

    Inherits website.published.multi.mixin so publishing and multi-website
    scoping come from the framework: it supplies is_published, website_id and
    the searchable website_published field.
    """

    _name = 'website_api.block_page'
    _inherit = ['website.published.multi.mixin']
    _description = 'Headless CMS Page'
    _order = 'name'

    name = fields.Char(required=True)
    slug = fields.Char(required=True, index=True, help="URL path segment, e.g. 'about-us'.")
    content_json = fields.Json(default=list, help="Published blocks: [{'type': ..., 'props': {...}}]")

    # Odoo 19 uses models.Constraint (the old _sql_constraints list is gone).
    _slug_website_uniq = models.Constraint(
        'unique(slug, website_id)',
        'A page with this slug already exists for this website.',
    )
```

- [ ] **Step 2: Add the draft-hiding record rule**

Replace `odoo-addon/website_api/security/website_api_security.xml`:

```xml
<?xml version="1.0" encoding="utf-8"?>
<odoo>
    <!-- Odoo 19 moved res.groups to base/models/res_groups.py and REPLACED
         category_id with privilege_id -> res.groups.privilege. The old
         category_id field no longer exists and raises ValueError at load. -->
    <record id="group_website_api_editor" model="res.groups">
        <field name="name">Website API Editor</field>
        <field name="sequence">10</field>
        <field name="privilege_id" ref="website.res_groups_privilege_website"/>
    </record>

    <!-- Table-level ACL is not row-level. This rule is what actually stops the
         public/portal user from reading unpublished draft pages. -->
    <record id="block_page_public_published_only" model="ir.rule">
        <field name="name">block_page: public sees published only</field>
        <field name="model_id" ref="model_website_api_block_page"/>
        <field name="domain_force">[('website_published', '=', True)]</field>
        <field name="groups" eval="[(4, ref('base.group_public')), (4, ref('base.group_portal'))]"/>
        <field name="perm_read" eval="True"/>
        <field name="perm_write" eval="False"/>
        <field name="perm_create" eval="False"/>
        <field name="perm_unlink" eval="False"/>
    </record>
</odoo>
```

- [ ] **Step 3: Add the backend view**

Create `odoo-addon/website_api/views/block_page_views.xml`:

```xml
<?xml version="1.0" encoding="utf-8"?>
<odoo>
    <record id="view_block_page_list" model="ir.ui.view">
        <field name="name">website_api.block_page.list</field>
        <field name="model">website_api.block_page</field>
        <field name="arch" type="xml">
            <list string="CMS Pages">
                <field name="name"/>
                <field name="slug"/>
                <field name="website_id"/>
                <field name="is_published"/>
            </list>
        </field>
    </record>

    <record id="view_block_page_form" model="ir.ui.view">
        <field name="name">website_api.block_page.form</field>
        <field name="model">website_api.block_page</field>
        <field name="arch" type="xml">
            <form string="CMS Page">
                <sheet>
                    <group>
                        <field name="name"/>
                        <field name="slug"/>
                        <field name="website_id"/>
                        <field name="is_published"/>
                    </group>
                    <group string="Blocks (JSON)">
                        <field name="content_json" nolabel="1"/>
                    </group>
                </sheet>
            </form>
        </field>
    </record>

    <record id="action_block_page" model="ir.actions.act_window">
        <field name="name">CMS Pages</field>
        <field name="res_model">website_api.block_page</field>
        <field name="view_mode">list,form</field>
    </record>

    <menuitem id="menu_website_api_root" name="Website API" web_icon="website,static/description/icon.png"/>
    <menuitem id="menu_block_page" parent="menu_website_api_root" action="action_block_page" name="CMS Pages" sequence="10"/>
</odoo>
```

- [ ] **Step 4: Install the module**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -i website_api --stop-after-init 2>&1 | tail -20
```
Expected: PASS — ends with `Modules loaded.` and no traceback. (This is the first green install.)

- [ ] **Step 5: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add block_page model with draft-hiding record rule and admin views"
```

---

## Task 4: Response envelope and exception mapping

Every endpoint returns one shape. The mapping function is pure so it is unit-testable without HTTP.

**Files:**
- Create: `odoo-addon/website_api/utils/response.py`
- Create: `odoo-addon/website_api/tests/test_utils.py`
- Modify: `odoo-addon/website_api/tests/__init__.py`

- [ ] **Step 1: Write the failing test**

Replace `odoo-addon/website_api/tests/__init__.py`:

```python
from . import test_utils
```

Create `odoo-addon/website_api/tests/test_utils.py`:

```python
from psycopg2 import IntegrityError

from odoo.exceptions import AccessError, MissingError, UserError, ValidationError
from odoo.tests import TransactionCase, tagged

from ..utils.response import ApiError, map_exception


@tagged('post_install', '-at_install')
class TestErrorMap(TransactionCase):

    def test_access_error_maps_to_403(self):
        self.assertEqual(map_exception(AccessError('nope'))[:2], (403, 'forbidden'))

    def test_missing_error_maps_to_404(self):
        self.assertEqual(map_exception(MissingError('gone'))[:2], (404, 'not_found'))

    def test_validation_error_maps_to_422(self):
        self.assertEqual(map_exception(ValidationError('bad'))[:2], (422, 'unprocessable'))

    def test_user_error_maps_to_422(self):
        self.assertEqual(map_exception(UserError('bad'))[:2], (422, 'unprocessable'))

    def test_integrity_error_maps_to_409(self):
        self.assertEqual(map_exception(IntegrityError('dup'))[:2], (409, 'conflict'))

    def test_unknown_error_maps_to_500_without_leaking_detail(self):
        status, code, message = map_exception(RuntimeError('secret internal detail'))
        self.assertEqual((status, code), (500, 'internal'))
        self.assertNotIn('secret internal detail', message)

    def test_api_error_carries_its_own_status(self):
        self.assertEqual(
            map_exception(ApiError(401, 'unauthorized', 'Authentication required'))[:2],
            (401, 'unauthorized'),
        )

    def test_subclasses_are_checked_before_user_error(self):
        # AccessError/MissingError/ValidationError all subclass UserError, so a
        # naive isinstance(exc, UserError) check first would swallow them as 422.
        self.assertEqual(map_exception(AccessError('nope'))[0], 403)
        self.assertEqual(map_exception(MissingError('gone'))[0], 404)
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -20
```
Expected: FAIL — `ModuleNotFoundError` / `ImportError` for `utils.response` (it does not exist yet).

- [ ] **Step 3: Write the implementation**

Create `odoo-addon/website_api/utils/response.py`:

```python
import logging

from psycopg2 import IntegrityError

from odoo.exceptions import AccessError, MissingError, UserError, ValidationError
from odoo.http import request

_logger = logging.getLogger(__name__)


class ApiError(Exception):
    """Raise inside a controller to return an explicit error envelope."""

    def __init__(self, status, code, message, details=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}


# ORDER MATTERS: AccessError, MissingError and ValidationError all subclass
# UserError, so UserError must be tested LAST or it swallows the specific ones.
ERROR_MAP = (
    (AccessError, 403, 'forbidden'),
    (MissingError, 404, 'not_found'),
    (ValidationError, 422, 'unprocessable'),
    (UserError, 422, 'unprocessable'),
    (IntegrityError, 409, 'conflict'),
)


def map_exception(exc):
    """Return (status, code, message) for an exception. Never leaks internals."""
    if isinstance(exc, ApiError):
        return exc.status, exc.code, exc.message
    for klass, status, code in ERROR_MAP:
        if isinstance(exc, klass):
            return status, code, str(exc)
    return 500, 'internal', 'Internal Server Error'


def request_id():
    """Correlation id generated by Nginx and forwarded to both runtimes."""
    return request.httprequest.headers.get('X-Request-Id') if request else None


def success(data, status=200, headers=None):
    body = {'data': data, 'meta': {'request_id': request_id()}}
    return request.make_json_response(body, status=status, headers=headers)


def error(status, code, message, details=None, headers=None):
    body = {
        'error': {'code': code, 'message': message, 'details': details or {}},
        'meta': {'request_id': request_id()},
    }
    return request.make_json_response(body, status=status, headers=headers)
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -20
```
Expected: PASS — `0 failed, 0 error(s)`.

- [ ] **Step 5: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add response envelope and exception-to-status mapping"
```

---

## Task 5: Request context helper

Bespoke `/api/` controllers do not get the website/company context that Odoo's own website controllers set up. Without it, `website_published` scoping and (later) pricelists silently break.

**Files:**
- Create: `odoo-addon/website_api/utils/context.py`

- [ ] **Step 1: Write the implementation**

Create `odoo-addon/website_api/utils/context.py`:

```python
from odoo.http import request


def apply_request_context():
    """Resolve the current website and bind its company into the request env.

    Odoo's own storefront controllers get this from the frontend dispatch chain,
    which our /api/v1 routes deliberately bypass. Without website_id in the
    context, the website_published search on published mixins does not scope to
    the current website. Later slices extend this with pricelist/fiscal position.
    """
    website = request.env['website'].get_current_website()
    request.website = website
    company = website.company_id
    request.update_env(context=dict(
        request.env.context,
        website_id=website.id,
        allowed_company_ids=[company.id],
    ))
    return website
```

- [ ] **Step 2: Register the import**

Append to `odoo-addon/website_api/utils/__init__.py` so the file now reads:

```python
from . import response
from . import context
```

- [ ] **Step 3: Verify the module still loads**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --stop-after-init 2>&1 | tail -10
```
Expected: PASS — `Modules loaded.` with no traceback.

- [ ] **Step 4: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add website/company request context helper"
```

---

## Task 6: The shared revalidation helper

**Every** later slice calls this one function. Slice 5 makes revalidation durable by changing only this file's body, so no call site inlines its own `postcommit.add`.

**Files:**
- Create: `odoo-addon/website_api/utils/revalidate.py`
- Modify: `odoo-addon/website_api/tests/test_utils.py`

- [ ] **Step 1: Write the failing test**

Append to `odoo-addon/website_api/tests/test_utils.py`:

```python
from ..utils.revalidate import _DATA_KEY, _register_revalidate


@tagged('post_install', '-at_install')
class TestRevalidateRegistration(TransactionCase):

    def setUp(self):
        super().setUp()
        icp = self.env['ir.config_parameter'].sudo()
        icp.set_param('website_api.revalidate_url', 'http://127.0.0.1:3000/api/revalidate')
        icp.set_param('website_api.revalidate_secret', 'test-secret')
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)

    def test_tags_accumulate_and_dedupe_within_one_transaction(self):
        _register_revalidate(self.env, {'page:a'})
        _register_revalidate(self.env, {'page:b', 'page:a'})
        self.assertEqual(self.env.cr.postcommit.data[_DATA_KEY], {'page:a', 'page:b'})

    def test_only_one_callback_is_registered_per_transaction(self):
        before = len(self.env.cr.postcommit._funcs)
        _register_revalidate(self.env, {'page:a'})
        _register_revalidate(self.env, {'page:b'})
        _register_revalidate(self.env, {'page:c'})
        self.assertEqual(len(self.env.cr.postcommit._funcs) - before, 1)

    def test_empty_tag_set_registers_nothing(self):
        before = len(self.env.cr.postcommit._funcs)
        _register_revalidate(self.env, set())
        self.assertEqual(len(self.env.cr.postcommit._funcs), before)
        self.assertNotIn(_DATA_KEY, self.env.cr.postcommit.data)

    def test_unconfigured_target_is_a_no_op(self):
        self.env['ir.config_parameter'].sudo().set_param('website_api.revalidate_url', '')
        before = len(self.env.cr.postcommit._funcs)
        _register_revalidate(self.env, {'page:a'})
        self.assertEqual(len(self.env.cr.postcommit._funcs), before)
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestRevalidateRegistration --stop-after-init 2>&1 | tail -20
```
Expected: FAIL — `ImportError`/`ModuleNotFoundError` for `utils.revalidate`.

- [ ] **Step 3: Write the implementation**

Create `odoo-addon/website_api/utils/revalidate.py`:

```python
import json
import logging
import urllib.error
import urllib.request

_logger = logging.getLogger(__name__)

URL_PARAM = 'website_api.revalidate_url'
SECRET_PARAM = 'website_api.revalidate_secret'
_DATA_KEY = 'website_api.revalidate_tags'  # Callbacks.data key convention: "{module}.{feature}"
_TIMEOUT = 5


def _register_revalidate(env, tags):
    """Queue ISR cache tags to be POSTed to Next.js AFTER the transaction commits.

    This is the ONLY sanctioned way to trigger revalidation. Calling the frontend
    from inside write()/create() would run pre-commit: the frontend would re-fetch
    over a separate connection and cache the OLD row, and a frontend outage would
    fail the ERP write. Registering post-commit avoids both.

    Tags accumulate in the cursor's callback data so a bulk write of N records
    results in ONE request carrying the union of tags, not N requests.
    """
    tags = set(tags or ())
    if not tags:
        return

    icp = env['ir.config_parameter'].sudo()
    url = icp.get_param(URL_PARAM)
    secret = icp.get_param(SECRET_PARAM)
    if not url or not secret:
        _logger.info("website_api: revalidation not configured; skipping tags %s", sorted(tags))
        return

    callbacks = env.cr.postcommit
    pending = callbacks.data.setdefault(_DATA_KEY, set())
    needs_callback = not pending
    pending.update(tags)

    if needs_callback:
        callbacks.add(lambda: _post_tags(url, secret, callbacks.data.pop(_DATA_KEY, set())))


def _post_tags(url, secret, tags):
    """Fire-and-forget POST. The frontend's time-based TTL is the safety net."""
    if not tags:
        return
    payload = json.dumps({'tags': sorted(tags)}).encode('utf-8')
    req = urllib.request.Request(
        url,
        data=payload,
        method='POST',
        headers={'Content-Type': 'application/json', 'X-Revalidate-Secret': secret},
    )
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
            resp.read()
        _logger.info("website_api: revalidated tags %s", sorted(tags))
    except (urllib.error.URLError, OSError):
        _logger.warning(
            "website_api: revalidation POST failed for tags %s; "
            "the frontend TTL will heal this", sorted(tags), exc_info=True,
        )
```

- [ ] **Step 4: Register the import**

Append to `odoo-addon/website_api/utils/__init__.py` so the file now reads:

```python
from . import response
from . import context
from . import revalidate
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestRevalidateRegistration --stop-after-init 2>&1 | tail -20
```
Expected: PASS — `0 failed, 0 error(s)`.

> `Callbacks._funcs` is a `collections.deque` (verified at `server/odoo/tools/misc.py:1141`), so `len()` on it is valid in the two counting assertions.

- [ ] **Step 6: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add shared post-commit revalidation helper with per-transaction dedup"
```

---

## Task 7: The auth guard — context, CSRF, and error trapping

**Files:**
- Create: `odoo-addon/website_api/utils/auth_guard.py`

- [ ] **Step 1: Write the implementation**

Create `odoo-addon/website_api/utils/auth_guard.py`:

```python
import functools
import hmac
import logging
import secrets
from urllib.parse import urlparse

from odoo.http import request

from .context import apply_request_context
from .response import ApiError, error, map_exception

_logger = logging.getLogger(__name__)

SAFE_METHODS = ('GET', 'HEAD', 'OPTIONS')
CSRF_COOKIE = 'csrf_token'
CSRF_HEADER = 'X-CSRF-Token'
ALLOWED_ORIGINS_PARAM = 'website_api.allowed_origins'


def _allowed_origins():
    raw = request.env['ir.config_parameter'].sudo().get_param(ALLOWED_ORIGINS_PARAM, '')
    return {o.strip().rstrip('/') for o in raw.split(',') if o.strip()}


def _origin_of(value):
    parsed = urlparse(value)
    if not parsed.scheme or not parsed.netloc:
        return None
    return f'{parsed.scheme}://{parsed.netloc}'


def _check_csrf():
    """Double-submit token + Origin/Referer allowlist on state-changing methods.

    We bypass Odoo's own CSRF protection (it is bound to its session/form layer),
    so cookie-authenticated mutations would otherwise be forgeable cross-site.
    SameSite alone does not cover top-level form POSTs.
    """
    http_request = request.httprequest
    if http_request.method in SAFE_METHODS:
        return

    cookie_token = http_request.cookies.get(CSRF_COOKIE)
    header_token = http_request.headers.get(CSRF_HEADER)
    if not cookie_token or not header_token or not hmac.compare_digest(cookie_token, header_token):
        raise ApiError(403, 'csrf_failed', 'CSRF token missing or invalid')

    allowed = _allowed_origins()
    if allowed:
        raw = http_request.headers.get('Origin') or http_request.headers.get('Referer') or ''
        origin = _origin_of(raw)
        if origin is None or origin not in allowed:
            raise ApiError(403, 'origin_rejected', 'Origin not allowed')


def _seed_csrf_cookie(response):
    """Give the SPA a token on any safe GET so its first mutation can double-submit.

    Deliberately NOT httpOnly: the double-submit pattern requires the client to
    read this value and echo it in a header a cross-site form cannot set.
    """
    if request.httprequest.cookies.get(CSRF_COOKIE):
        return response
    response.set_cookie(
        CSRF_COOKIE,
        secrets.token_urlsafe(32),
        httponly=False,
        samesite='Lax',
        secure=request.httprequest.scheme == 'https',
        path='/',
    )
    return response


def api_endpoint(csrf=True):
    """Wrap a controller body: bind context, enforce CSRF, map errors to the envelope.

    Without this, an uncaught ORM exception returns Odoo's HTML error page
    instead of JSON, and later slices silently lose website scoping.
    """
    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            try:
                apply_request_context()
                if csrf:
                    _check_csrf()
                response = func(*args, **kwargs)
            except Exception as exc:  # noqa: BLE001 - deliberate boundary
                status, code, message = map_exception(exc)
                if status >= 500:
                    _logger.exception("website_api: unhandled error in %s", func.__name__)
                return error(status, code, message)
            return _seed_csrf_cookie(response)
        return wrapper
    return decorator


def require_user(func):
    """Reject the public user. Apply INSIDE api_endpoint so the error is enveloped.

    Authorization itself stays in Odoo: this only asserts "someone is logged in".
    Which records they may see is decided by record rules, never by the frontend.
    """
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        if request.env.user._is_public():
            raise ApiError(401, 'unauthorized', 'Authentication required')
        return func(*args, **kwargs)
    return wrapper
```

- [ ] **Step 2: Register the import**

Append to `odoo-addon/website_api/utils/__init__.py` so the file now reads — `auth_guard` **last**, because it imports from `context` and `response`:

```python
from . import response
from . import context
from . import revalidate
from . import auth_guard
```

- [ ] **Step 3: Verify the module still loads**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --stop-after-init 2>&1 | tail -10
```
Expected: PASS — `Modules loaded.` with no traceback.

- [ ] **Step 4: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add auth guard with CSRF double-submit and error enveloping"
```

---

## Task 8: `GET /api/v1/pages/<slug>` with draft-leak denial tests

**Files:**
- Create: `odoo-addon/website_api/controllers/pages.py`
- Create: `odoo-addon/website_api/tests/test_pages.py`
- Modify: `odoo-addon/website_api/tests/__init__.py`

- [ ] **Step 1: Write the failing test**

Replace `odoo-addon/website_api/tests/__init__.py`:

```python
from . import test_utils
from . import test_pages
```

Create `odoo-addon/website_api/tests/test_pages.py`:

```python
import json

from odoo.tests import HttpCase, tagged


@tagged('post_install', '-at_install')
class TestPages(HttpCase):

    def setUp(self):
        super().setUp()
        Page = self.env['website_api.block_page']
        self.published = Page.create({
            'name': 'About Us',
            'slug': 'about-us',
            'is_published': True,
            'content_json': [{'type': 'hero', 'props': {'title': 'Hello'}}],
        })
        self.draft = Page.create({
            'name': 'Secret Draft',
            'slug': 'secret-draft',
            'is_published': False,
            'content_json': [{'type': 'hero', 'props': {'title': 'Unreleased'}}],
        })

    def test_published_page_returns_200(self):
        response = self.url_open('/api/v1/pages/about-us')
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body['data']['slug'], 'about-us')
        self.assertEqual(body['data']['name'], 'About Us')
        self.assertEqual(body['data']['blocks'][0]['props']['title'], 'Hello')

    def test_response_uses_the_standard_envelope(self):
        body = self.url_open('/api/v1/pages/about-us').json()
        self.assertIn('data', body)
        self.assertIn('meta', body)
        self.assertIn('request_id', body['meta'])

    def test_unknown_slug_returns_404_envelope_not_html(self):
        response = self.url_open('/api/v1/pages/no-such-page')
        self.assertEqual(response.status_code, 404)
        self.assertIn('application/json', response.headers['Content-Type'])
        self.assertEqual(response.json()['error']['code'], 'not_found')

    def test_draft_page_is_not_readable_by_the_public(self):
        # DENIAL TEST: an unpublished page must never reach an anonymous caller.
        response = self.url_open('/api/v1/pages/secret-draft')
        self.assertEqual(response.status_code, 404)
        self.assertNotIn('Unreleased', response.text)

    def test_csrf_token_cookie_is_seeded_on_a_safe_get(self):
        response = self.url_open('/api/v1/pages/about-us')
        self.assertIn('csrf_token', response.cookies.get_dict())
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestPages --stop-after-init 2>&1 | tail -25
```
Expected: FAIL — `controllers/pages.py` is still the `# stub` file, so no `/api/v1/pages/<slug>` route is registered. Odoo returns its 404 HTML page and the tests blow up on `response.json()` with a `JSONDecodeError` (and the status assertions fail).

- [ ] **Step 3: Write the implementation**

Create `odoo-addon/website_api/controllers/pages.py`:

```python
from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.response import ApiError, success


class PagesController(http.Controller):

    @http.route(
        '/api/v1/pages/<string:slug>',
        type='http', auth='public', methods=['GET'],
        csrf=False, save_session=False,
    )
    @api_endpoint()
    def get_page(self, slug, **kwargs):
        """Return one published CMS page.

        The public ir.rule already restricts this model to published rows; the
        explicit domain below is defence in depth, not the primary control.
        """
        page = request.env['website_api.block_page'].search([
            ('slug', '=', slug),
            ('website_published', '=', True),
        ], limit=1)
        if not page:
            raise ApiError(404, 'not_found', 'Page not found')
        return success({
            'slug': page.slug,
            'name': page.name,
            'blocks': page.content_json or [],
        })
```

> `type='http'` (never `type='json'`, which re-imposes a JSON-RPC envelope). `csrf=False` disables Odoo's own form-CSRF; our guard enforces the API's CSRF. `save_session=False` keeps anonymous reads from minting sessions.

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestPages --stop-after-init 2>&1 | tail -25
```
Expected: PASS — `0 failed, 0 error(s)`.

- [ ] **Step 5: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add published page endpoint with draft-leak denial tests"
```

---

## Task 9: `GET /api/v1/me` — prove session binding

**Files:**
- Create: `odoo-addon/website_api/controllers/me.py`
- Create: `odoo-addon/website_api/tests/test_me.py`
- Modify: `odoo-addon/website_api/tests/__init__.py`

- [ ] **Step 1: Write the failing test**

Replace `odoo-addon/website_api/tests/__init__.py`:

```python
from . import test_utils
from . import test_pages
from . import test_me
```

Create `odoo-addon/website_api/tests/test_me.py`:

```python
from odoo.tests import HttpCase, tagged


@tagged('post_install', '-at_install')
class TestMe(HttpCase):

    def test_anonymous_caller_is_not_authenticated(self):
        body = self.url_open('/api/v1/me').json()
        self.assertFalse(body['data']['authenticated'])
        self.assertIsNone(body['data']['partner'])

    def test_session_cookie_binds_the_request_to_the_real_user(self):
        # Proves auth='public' + a session cookie yields the logged-in user,
        # which is what makes Odoo's record rules apply to our endpoints.
        self.authenticate('admin', 'admin')
        body = self.url_open('/api/v1/me').json()
        self.assertTrue(body['data']['authenticated'])
        self.assertEqual(
            body['data']['partner']['id'],
            self.env.ref('base.user_admin').partner_id.id,
        )
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestMe --stop-after-init 2>&1 | tail -25
```
Expected: FAIL — `controllers/me.py` does not exist yet, so no `/api/v1/me` route is registered. Odoo returns its 404 HTML page and the tests blow up on `response.json()` with a `JSONDecodeError`.

- [ ] **Step 3: Write the implementation**

Create `odoo-addon/website_api/controllers/me.py`:

```python
from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.response import success


class MeController(http.Controller):

    @http.route(
        '/api/v1/me',
        type='http', auth='public', methods=['GET'],
        csrf=False, save_session=False,
    )
    @api_endpoint()
    def me(self, **kwargs):
        """Report who Odoo resolved from the forwarded session cookie."""
        user = request.env.user
        if user._is_public():
            return success({'authenticated': False, 'partner': None})
        return success({
            'authenticated': True,
            'partner': {'id': user.partner_id.id, 'name': user.partner_id.name},
        })
```

- [ ] **Step 4: Register the import**

Replace `odoo-addon/website_api/controllers/__init__.py`:

```python
from . import pages
from . import me
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestMe --stop-after-init 2>&1 | tail -25
```
Expected: PASS — `0 failed, 0 error(s)`.

- [ ] **Step 6: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add /me endpoint proving session-cookie user binding"
```

---

## Task 10: Fire revalidation when a page changes

**Files:**
- Modify: `odoo-addon/website_api/models/website_block.py`
- Modify: `odoo-addon/website_api/tests/test_utils.py`

- [ ] **Step 1: Write the failing test**

Append to `odoo-addon/website_api/tests/test_utils.py`:

```python
@tagged('post_install', '-at_install')
class TestPageRevalidationHooks(TransactionCase):

    def setUp(self):
        super().setUp()
        icp = self.env['ir.config_parameter'].sudo()
        icp.set_param('website_api.revalidate_url', 'http://127.0.0.1:3000/api/revalidate')
        icp.set_param('website_api.revalidate_secret', 'test-secret')
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)

    def _pending(self):
        return self.env.cr.postcommit.data.get(_DATA_KEY, set())

    def test_create_queues_the_page_tag(self):
        self.env['website_api.block_page'].create({'name': 'A', 'slug': 'a'})
        self.assertIn('page:a', self._pending())

    def test_write_queues_both_old_and_new_slug(self):
        page = self.env['website_api.block_page'].create({'name': 'A', 'slug': 'a'})
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)
        page.write({'slug': 'a-renamed'})
        # The old URL's cache entry must be invalidated too, or it serves forever.
        self.assertEqual(self._pending(), {'page:a', 'page:a-renamed'})

    def test_unlink_queues_the_page_tag(self):
        page = self.env['website_api.block_page'].create({'name': 'A', 'slug': 'a'})
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)
        page.unlink()
        self.assertIn('page:a', self._pending())

    def test_bulk_write_emits_one_union_not_n_requests(self):
        Page = self.env['website_api.block_page']
        pages = Page.create([{'name': 'A', 'slug': 'a'}, {'name': 'B', 'slug': 'b'}])
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)
        before = len(self.env.cr.postcommit._funcs)
        pages.write({'is_published': True})
        self.assertEqual(len(self.env.cr.postcommit._funcs) - before, 1)
        self.assertEqual(self._pending(), {'page:a', 'page:b'})
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestPageRevalidationHooks --stop-after-init 2>&1 | tail -25
```
Expected: FAIL — `AssertionError` / `KeyError`, because nothing queues tags yet.

- [ ] **Step 3: Write the implementation**

Replace `odoo-addon/website_api/models/website_block.py` entirely:

```python
from odoo import api, fields, models

from ..utils.revalidate import _register_revalidate


class BlockPage(models.Model):
    """A CMS page stored as an ordered array of typed blocks.

    Inherits website.published.multi.mixin so publishing and multi-website
    scoping come from the framework: it supplies is_published, website_id and
    the searchable website_published field.
    """

    _name = 'website_api.block_page'
    _inherit = ['website.published.multi.mixin']
    _description = 'Headless CMS Page'
    _order = 'name'

    name = fields.Char(required=True)
    slug = fields.Char(required=True, index=True, help="URL path segment, e.g. 'about-us'.")
    content_json = fields.Json(default=list, help="Published blocks: [{'type': ..., 'props': {...}}]")

    # Odoo 19 uses models.Constraint (the old _sql_constraints list is gone).
    _slug_website_uniq = models.Constraint(
        'unique(slug, website_id)',
        'A page with this slug already exists for this website.',
    )

    def _revalidate_tags(self):
        return {f'page:{page.slug}' for page in self if page.slug}

    @api.model_create_multi
    def create(self, vals_list):
        records = super().create(vals_list)
        _register_revalidate(self.env, records._revalidate_tags())
        return records

    def write(self, vals):
        # Capture the OLD slugs first: renaming must invalidate the old URL too,
        # otherwise its cached entry is served indefinitely.
        tags = self._revalidate_tags()
        result = super().write(vals)
        tags |= self._revalidate_tags()
        _register_revalidate(self.env, tags)
        return result

    def unlink(self):
        tags = self._revalidate_tags()
        result = super().unlink()
        _register_revalidate(self.env, tags)
        return result
```

- [ ] **Step 4: Run the full suite to verify it passes**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -25
```
Expected: PASS — all classes green, `0 failed, 0 error(s)`.

- [ ] **Step 5: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: queue post-commit revalidation on page create, write, and unlink"
```

---

## Task 11: Scaffold the Next.js app and the Odoo client

**Files:**
- Create: `nextjs-app/` (scaffold)
- Create: `nextjs-app/lib/odoo.ts`
- Create: `nextjs-app/.env.example`

- [ ] **Step 1: Scaffold**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && npx --yes create-next-app@latest nextjs-app --typescript --app --tailwind --eslint --src-dir=false --import-alias "@/*" --use-npm --no-turbopack
```
Expected: completes with `Success! Created nextjs-app`.

> Tailwind is included deliberately: Slice 4 adds ~10 styled block components, and retrofitting it later is friction.

- [ ] **Step 2: Create the environment example**

Create `nextjs-app/.env.example`:

```bash
# Base URL of the Odoo REST API (server-side calls bypass Nginx in dev)
ODOO_API_BASE=http://127.0.0.1:8069
# Must equal the website_api.revalidate_secret Odoo config parameter
REVALIDATE_SECRET=replace-me
```

- [ ] **Step 3: Create the Odoo client**

Create `nextjs-app/lib/odoo.ts`:

```ts
import { cookies } from 'next/headers';

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';

export type Envelope<T> = {
  data: T;
  meta: { request_id: string | null };
};

export type ApiErrorBody = {
  error: { code: string; message: string; details: Record<string, unknown> };
};

export class OdooApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

type FetchOptions = {
  /** ISR cache tags. Omit for per-user data, which must never be cached. */
  tags?: string[];
  /** Time-based fallback in seconds; the safety net if a webhook is lost. */
  revalidate?: number;
  /** Forward the caller's Odoo session so record rules apply to the real user. */
  forwardSession?: boolean;
};

/**
 * Server-side fetch against the Odoo REST API.
 *
 * Anonymous, cacheable reads leave forwardSession off. Anything per-user MUST
 * set forwardSession and stay uncached, or one user's data lands in a shared
 * cache entry.
 */
export async function odooFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { tags, revalidate, forwardSession = false } = options;

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (forwardSession) {
    const sessionId = (await cookies()).get('session_id')?.value;
    if (sessionId) headers.Cookie = `session_id=${sessionId}`;
  }

  const response = await fetch(`${ODOO_API_BASE}${path}`, {
    headers,
    ...(forwardSession
      ? { cache: 'no-store' as const }
      : { next: { tags, revalidate } }),
  });

  const body = await response.json();

  if (!response.ok) {
    const { error } = body as ApiErrorBody;
    throw new OdooApiError(response.status, error?.code ?? 'unknown', error?.message ?? 'Request failed');
  }

  return (body as Envelope<T>).data;
}
```

- [ ] **Step 4: Verify it builds**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run build 2>&1 | tail -15
```
Expected: PASS — build completes with no TypeScript errors.

- [ ] **Step 5: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: scaffold Next.js app with session-forwarding Odoo client"
```

---

## Task 12: Block components and the registry

**Files:**
- Create: `nextjs-app/components/blocks/Hero.tsx`, `RichText.tsx`, `Columns.tsx`, `index.tsx`

- [ ] **Step 1: Create the three block components**

Create `nextjs-app/components/blocks/Hero.tsx`:

```tsx
export type HeroProps = { title?: string; subtitle?: string };

export default function Hero({ title, subtitle }: HeroProps) {
  return (
    <section className="py-16 text-center">
      <h1 className="text-4xl font-bold tracking-tight">{title}</h1>
      {subtitle ? <p className="mt-4 text-lg text-gray-600">{subtitle}</p> : null}
    </section>
  );
}
```

Create `nextjs-app/components/blocks/RichText.tsx`:

```tsx
export type RichTextProps = { text?: string };

export default function RichText({ text }: RichTextProps) {
  return (
    <section className="prose mx-auto py-8">
      {text?.split('\n\n').map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
    </section>
  );
}
```

Create `nextjs-app/components/blocks/Columns.tsx`:

```tsx
export type ColumnsProps = { columns?: { heading?: string; body?: string }[] };

export default function Columns({ columns = [] }: ColumnsProps) {
  return (
    <section className="grid gap-8 py-8 md:grid-cols-2">
      {columns.map((column, index) => (
        <div key={index}>
          <h2 className="text-xl font-semibold">{column.heading}</h2>
          <p className="mt-2 text-gray-600">{column.body}</p>
        </div>
      ))}
    </section>
  );
}
```

- [ ] **Step 2: Create the registry**

Create `nextjs-app/components/blocks/index.tsx`:

```tsx
import type { ComponentType } from 'react';
import Hero from './Hero';
import RichText from './RichText';
import Columns from './Columns';

export type Block = { type: string; props?: Record<string, unknown> };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const REGISTRY: Record<string, ComponentType<any>> = {
  hero: Hero,
  rich_text: RichText,
  columns: Columns,
};

/**
 * Render one block. Unknown types render nothing on purpose: Odoo may publish a
 * block type this frontend build does not know yet, and that must not crash the
 * page.
 */
export function renderBlock(block: Block, key: number) {
  const Component = REGISTRY[block.type];
  if (!Component) return null;
  return <Component key={key} {...(block.props ?? {})} />;
}
```

- [ ] **Step 3: Verify it builds**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run build 2>&1 | tail -15
```
Expected: PASS — no TypeScript errors.

- [ ] **Step 4: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add block components and forward-compatible registry"
```

---

## Task 13: The catch-all ISR page route

**Files:**
- Create: `nextjs-app/app/[[...slug]]/page.tsx`
- Delete: `nextjs-app/app/page.tsx` (replaced by the catch-all)

- [ ] **Step 1: Remove the scaffold home page**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && rm -f app/page.tsx && mkdir -p "app/[[...slug]]"
```

- [ ] **Step 2: Create the catch-all route**

Create `nextjs-app/app/[[...slug]]/page.tsx` — note the **double** brackets: an optional catch-all also matches `/`, which a required `[...slug]` does not, and `/` must resolve to the `home` slug.

```tsx
import { notFound } from 'next/navigation';
import { odooFetch, OdooApiError } from '@/lib/odoo';
import { renderBlock, type Block } from '@/components/blocks';

type PageData = { slug: string; name: string; blocks: Block[] };

// Time-based fallback: if a revalidation webhook is ever lost, the page still
// self-heals within the hour. On-demand tag revalidation is the fast path.
export const revalidate = 3600;

export default async function CmsPage({ params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const path = slug?.join('/') ?? 'home';

  let page: PageData;
  try {
    page = await odooFetch<PageData>(`/api/v1/pages/${encodeURIComponent(path)}`, {
      tags: [`page:${path}`],
      revalidate,
    });
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }

  return <main className="mx-auto max-w-4xl px-4">{page.blocks.map(renderBlock)}</main>;
}
```

- [ ] **Step 3: Verify it builds**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run build 2>&1 | tail -15
```
Expected: PASS — no TypeScript errors.

- [ ] **Step 4: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: render CMS pages through a catch-all ISR route"
```

---

## Task 14: The revalidation receiver

**Files:**
- Create: `nextjs-app/app/api/revalidate/route.ts`

- [ ] **Step 1: Create the route**

Create `nextjs-app/app/api/revalidate/route.ts`:

```ts
import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';

/**
 * Receives cache tags from Odoo's post-commit hook.
 *
 * Authenticated by a shared secret, not a session cookie, so it is deliberately
 * outside the CSRF/session guard: it is a server-to-server call.
 */
export async function POST(request: Request) {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret || request.headers.get('X-Revalidate-Secret') !== secret) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { tags } = (await request.json()) as { tags?: string[] };
  if (!Array.isArray(tags) || tags.length === 0) {
    return NextResponse.json({ error: 'no tags supplied' }, { status: 400 });
  }

  for (const tag of tags) revalidateTag(tag);

  return NextResponse.json({ revalidated: tags });
}
```

- [ ] **Step 2: Verify it builds**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run build 2>&1 | tail -15
```
Expected: PASS — no TypeScript errors.

- [ ] **Step 3: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: add secret-authenticated revalidation receiver"
```

---

## Task 15: Nginx configuration

**Files:**
- Create: `deploy/nginx.conf.example`

- [ ] **Step 1: Create the config**

Create `deploy/nginx.conf.example`:

```nginx
# Same-origin split. Longest-prefix match means /api/v1/ wins over /api/.
#
# Project routing standard:
#   /api/v1/*        -> Odoo   (the REST API)
#   all other /api/* -> Next.js (BFF routes: revalidate, webhooks, health, draft)
# Keeping every Next-owned API route outside /api/v1/ avoids per-route carve-outs.
server {
    listen 80;
    server_name example.com;

    location /api/v1/ {
        proxy_pass http://127.0.0.1:8069;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Request-Id $request_id;
        # Never cache anything carrying a session cookie.
        proxy_no_cache $http_cookie;
        proxy_cache_bypass $http_cookie;
    }

    # Odoo-served media and native payment paths (unused in Slice 0, carved out
    # now so later slices do not silently 404 acquirer callbacks).
    location /web/image/ { proxy_pass http://127.0.0.1:8069; }
    location /payment/   { proxy_pass http://127.0.0.1:8069; }

    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Request-Id $request_id;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Request-Id $request_id;
    }
}
```

- [ ] **Step 2: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "docs: add Nginx same-origin routing example"
```

---

## Task 16: End-to-end verification

Prove the whole loop: author in Odoo → render in Next.js → publish → cache updates.

**Files:** none (verification only)

- [ ] **Step 1: Configure the revalidation target in Odoo**

Start Odoo (`cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf`), open **Settings → Technical → System Parameters**, and create:

| Key | Value |
|---|---|
| `website_api.revalidate_url` | `http://127.0.0.1:3000/api/revalidate` |
| `website_api.revalidate_secret` | `dev-secret` |
| `website_api.allowed_origins` | `http://localhost:3000` |

- [ ] **Step 2: Configure and start Next.js**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && cp .env.example .env.local && sed -i '' 's/replace-me/dev-secret/' .env.local && npm run build && npm run start
```
Expected: Next.js listens on `http://localhost:3000`.

- [ ] **Step 3: Author a published page in Odoo**

In Odoo, go to **Website API → CMS Pages**, create a record with Name `Home`, Slug `home`, Published ticked, and `content_json`:

```json
[{"type": "hero", "props": {"title": "Hello from Odoo", "subtitle": "Rendered by Next.js"}}]
```

- [ ] **Step 4: Verify the API and the rendered page**

```bash
curl -s http://127.0.0.1:8069/api/v1/pages/home | head -c 400; echo; curl -s http://localhost:3000/home | grep -o "Hello from Odoo" | head -1
```
Expected: the JSON envelope with `"data"` and `"meta"`, then `Hello from Odoo`.

- [ ] **Step 5: Verify revalidation closes the loop**

Change the hero title in Odoo to `Updated title` and save, then:

```bash
curl -s http://localhost:3000/home | grep -o "Updated title" | head -1
```
Expected: `Updated title` — proving the post-commit hook reached `/api/revalidate` and `revalidateTag` invalidated the ISR entry. (Check the Odoo log for `website_api: revalidated tags ['page:home']`.)

- [ ] **Step 6: Verify a draft never leaks**

Create a second page with Slug `draft-test` and Published **unticked**, then:

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8069/api/v1/pages/draft-test
```
Expected: `404`.

- [ ] **Step 7: Run the full test suite one last time**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -20
```
Expected: PASS — `0 failed, 0 error(s)`.

- [ ] **Step 8: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "chore: complete Slice 0 walking skeleton"
```

---

## Task 17: Playwright end-to-end suite

Browser-level proof of the whole architecture. This is the slice's exit gate: it must pass before Slice 1 starts.

**Files:**
- Modify: `nextjs-app/package.json` (dev dependency + script)
- Create: `nextjs-app/playwright.config.ts`
- Create: `nextjs-app/e2e/odoo.ts`
- Create: `nextjs-app/e2e/cms-page.spec.ts`

**Prerequisite:** Odoo must be running with the Task 16 system parameters configured (`cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf`). Playwright starts the Next.js server itself.

- [ ] **Step 1: Install Playwright**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm install -D @playwright/test && npx playwright install chromium
```
Expected: install completes and Chromium downloads.

- [ ] **Step 2: Create the Playwright config**

Create `nextjs-app/playwright.config.ts`:

```ts
import { defineConfig } from '@playwright/test';

// ISR and revalidateTag only behave correctly in a production build, so the e2e
// suite runs against `next build && next start`, never the dev server.
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false, // tests mutate shared Odoo records
  workers: 1,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:3000', trace: 'on-first-retry' },
  webServer: {
    command: 'npm run build && npm run start',
    url: 'http://127.0.0.1:3000',
    timeout: 180_000,
    reuseExistingServer: true,
  },
});
```

- [ ] **Step 3: Create the Odoo RPC helper**

Create `nextjs-app/e2e/odoo.ts`:

```ts
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';

const ODOO_BASE_URL = process.env.ODOO_BASE_URL ?? 'http://127.0.0.1:8069';
const ODOO_DB = process.env.ODOO_DB ?? 'odoo_nextjs';
const ODOO_LOGIN = process.env.ODOO_LOGIN ?? 'admin';
const ODOO_PASSWORD = process.env.ODOO_PASSWORD ?? 'admin';

/**
 * Authenticate against Odoo's own JSON-RPC.
 *
 * The e2e suite seeds fixtures through Odoo's back office rather than our REST
 * API on purpose: the point is to prove that a change made in the ERP reaches
 * the rendered frontend, so the test must not use the same path it is verifying.
 */
export async function authenticatedOdoo(): Promise<APIRequestContext> {
  const context = await playwrightRequest.newContext({ baseURL: ODOO_BASE_URL });
  const response = await context.post('/web/session/authenticate', {
    data: {
      jsonrpc: '2.0',
      method: 'call',
      params: { db: ODOO_DB, login: ODOO_LOGIN, password: ODOO_PASSWORD },
    },
  });
  const body = await response.json();
  if (body.error || !body.result?.uid) {
    throw new Error(`Odoo authentication failed: ${JSON.stringify(body.error ?? body)}`);
  }
  return context;
}

export async function callKw<T>(
  context: APIRequestContext,
  model: string,
  method: string,
  args: unknown[],
  kwargs: Record<string, unknown> = {},
): Promise<T> {
  const response = await context.post('/web/dataset/call_kw', {
    data: { jsonrpc: '2.0', method: 'call', params: { model, method, args, kwargs } },
  });
  const body = await response.json();
  if (body.error) {
    throw new Error(`${model}.${method} failed: ${JSON.stringify(body.error)}`);
  }
  return body.result as T;
}

const PAGE_MODEL = 'website_api.block_page';

export async function deletePagesBySlug(context: APIRequestContext, slugs: string[]) {
  const ids = await callKw<number[]>(context, PAGE_MODEL, 'search', [[['slug', 'in', slugs]]]);
  if (ids.length) await callKw(context, PAGE_MODEL, 'unlink', [ids]);
}

export async function createPage(
  context: APIRequestContext,
  values: { name: string; slug: string; is_published: boolean; content_json: unknown },
): Promise<number> {
  return callKw<number>(context, PAGE_MODEL, 'create', [values]);
}

export async function writePage(
  context: APIRequestContext,
  id: number,
  values: Record<string, unknown>,
): Promise<boolean> {
  return callKw<boolean>(context, PAGE_MODEL, 'write', [[id], values]);
}
```

- [ ] **Step 4: Write the e2e specs**

Create `nextjs-app/e2e/cms-page.spec.ts`:

```ts
import { test, expect, type APIRequestContext } from '@playwright/test';
import { authenticatedOdoo, createPage, deletePagesBySlug, writePage } from './odoo';

const PUBLISHED_SLUG = 'e2e-published';
const DRAFT_SLUG = 'e2e-draft';

let odoo: APIRequestContext;
let publishedPageId: number;

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  await deletePagesBySlug(odoo, [PUBLISHED_SLUG, DRAFT_SLUG]);

  publishedPageId = await createPage(odoo, {
    name: 'E2E Published',
    slug: PUBLISHED_SLUG,
    is_published: true,
    content_json: [
      { type: 'hero', props: { title: 'Published by Odoo', subtitle: 'Rendered by Next.js' } },
      { type: 'rich_text', props: { text: 'First paragraph.\n\nSecond paragraph.' } },
    ],
  });

  await createPage(odoo, {
    name: 'E2E Draft',
    slug: DRAFT_SLUG,
    is_published: false,
    content_json: [{ type: 'hero', props: { title: 'TOP SECRET DRAFT' } }],
  });
});

test.afterAll(async () => {
  await deletePagesBySlug(odoo, [PUBLISHED_SLUG, DRAFT_SLUG]);
  await odoo.dispose();
});

test('renders a published page authored in Odoo', async ({ page }) => {
  await page.goto(`/${PUBLISHED_SLUG}`);
  await expect(page.getByRole('heading', { name: 'Published by Odoo' })).toBeVisible();
  await expect(page.getByText('Rendered by Next.js')).toBeVisible();
  await expect(page.getByText('First paragraph.')).toBeVisible();
});

test('renders unknown block types as nothing instead of crashing', async ({ page }) => {
  await writePage(odoo, publishedPageId, {
    content_json: [
      { type: 'hero', props: { title: 'Still Fine' } },
      { type: 'not_a_real_block_type', props: { whatever: true } },
    ],
  });
  await expect(async () => {
    await page.goto(`/${PUBLISHED_SLUG}`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: 'Still Fine' })).toBeVisible();
  }).toPass({ timeout: 20_000 });
});

test('does not expose an unpublished draft', async ({ page }) => {
  const response = await page.goto(`/${DRAFT_SLUG}`);
  expect(response?.status()).toBe(404);
  await expect(page.getByText('TOP SECRET DRAFT')).toHaveCount(0);
});

test('propagates an Odoo edit to the rendered page via revalidation', async ({ page }) => {
  await page.goto(`/${PUBLISHED_SLUG}`);

  await writePage(odoo, publishedPageId, {
    content_json: [{ type: 'hero', props: { title: 'Updated In Odoo' } }],
  });

  // The post-commit hook POSTs to /api/revalidate, which calls revalidateTag.
  // Poll rather than sleep: the webhook is asynchronous by design.
  await expect(async () => {
    await page.goto(`/${PUBLISHED_SLUG}`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: 'Updated In Odoo' })).toBeVisible();
  }).toPass({ timeout: 20_000 });
});
```

- [ ] **Step 5: Add the npm script**

Add to the `scripts` block of `nextjs-app/package.json`:

```json
"test:e2e": "playwright test"
```

- [ ] **Step 6: Run the suite**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run test:e2e 2>&1 | tail -30
```
Expected: PASS — 4 passed. **If any test fails, fix the underlying bug (not the test) and re-run until green.**

- [ ] **Step 7: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "test: add Playwright e2e covering rendering, draft privacy, and revalidation"
```

---

## Definition of done

- [ ] `-i website_api --stop-after-init` installs cleanly.
- [ ] `GET /api/v1/pages/<slug>` and `GET /api/v1/me` both return the standard envelope.
- [ ] Unpublished pages return 404 to the public — enforced by an `ir.rule`, covered by a denial test.
- [ ] Errors return JSON envelopes with correct status codes, never Odoo's HTML error page.
- [ ] A Next.js page renders Odoo content and refreshes on publish via post-commit revalidation (smoke-checked in Task 16, browser-verified in Task 17).
- [ ] All Odoo tests pass.
- [ ] **Playwright e2e passes in a real browser** (Task 17).
- [ ] The repo is under git; the real `odoo.conf` is not tracked.

> **Per-slice testing policy (user directive, 2026-07-31):** every slice's exit gate is Playwright e2e + the unit/HttpCase suite + fixing anything they find, *before* the next slice starts. Playwright is therefore introduced **here in Slice 0**, not deferred to Slice 5. Slice 5 keeps CI wiring (running this suite in a pipeline) but no longer owns first-time e2e setup.

## Notes for later slices

- **Always** call `_register_revalidate(env, tags)`; never inline `postcommit.add`. Slice 5 swaps its body for a durable outbox, and inlined call sites would be missed.
- `@require_user` and the CSRF path ship here but are first exercised in Slice 2 (the first authenticated writes) — Slice 2 owns adding the forged-`Origin` denial test.
- Slice 1 extends `utils/context.py` with the lazy `request.pricelist` / `request.fiscal_position` / `request.cart` attributes that `_get_combination_info` requires, and adds `website_sale_stock` to the manifest.
