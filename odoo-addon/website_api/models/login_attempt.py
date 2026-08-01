"""Shared per-account login failure counter.

Keyed on the login string, deliberately: Odoo's own per-IP cooldown
(res_users.py) is defeated by rotating IPs against one account.

The model exists for the table, the ACL and back-office inspection. Every
read and write goes through utils/throttle.py on a dedicated cursor - see
that module for why the ORM is not used on this table at runtime.
"""

from odoo import fields, models


class LoginAttempt(models.Model):
    _name = 'website_api.login_attempt'
    _description = 'Per-account login failure counter'

    login = fields.Char(required=True, index=True)
    failures = fields.Integer(default=0, required=True)
    last_failure = fields.Datetime()

    # Also the ON CONFLICT (login) arbiter in utils/throttle.py: without a
    # unique index that upsert is a syntax error, not merely unenforced.
    _login_uniq = models.Constraint('unique(login)', 'One counter per login')
