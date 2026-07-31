"""Load a chart of accounts so account_payment can post payments.

Run once per database, BEFORE the Slice 3 test suite:

    cd /Users/hacenemeziani/Documents/github/odoo19
    python3 server/odoo-bin shell -c odoo.conf --no-http \
        < ".../odoo-addon/website_api/tools/load_chart_of_accounts.py"

Why this is not automatic: Odoo DOES try to auto-load a chart when a module
carrying one is installed (account/models/ir_module.py:64-84), but the hook is
guarded by `len(self) == 1` on the ir.module.module write. Installing several
modules in one -i batch writes a multi-record recordset, the hook never arms,
and you end up with `account` installed and zero account.account rows - exactly
the state this database was in.

Without a chart there is no bank journal, so payment.provider._compute_journal_id
resolves nothing, _ensure_payment_method_line creates no
account.payment.method.line, and account.payment.action_post() raises
"You can't create a new payment without an outstanding payments/receipts
account" (account/models/account_payment.py:285-288).

Side effect worth knowing: generic_coa sets account_fiscal_country_id to base.us
(account/models/template_generic_coa.py:37) and _pre_load_data then aligns the
company currency to the fiscal country's (chart_template.py:505-509), i.e. USD.
"""

company = env['res.company'].browse(1)
if company.chart_template:
    print(f"chart template already loaded: {company.chart_template!r} - nothing to do")
else:
    env['account.chart.template'].try_loading('generic_coa', company, install_demo=False)
    print(f"loaded generic_coa into {company.name!r}")

bank = env['account.journal'].search(
    [('company_id', '=', company.id), ('type', '=', 'bank')], limit=1)
print(f"bank journal: {bank.name if bank else 'MISSING - payments will fail'}")
env.cr.commit()
