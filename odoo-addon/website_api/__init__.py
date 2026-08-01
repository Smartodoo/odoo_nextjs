from . import models
from . import controllers
from . import utils

# At module scope on purpose: post_init_hook only fires on install
# (odoo/modules/loading.py:227-230), so a worker booting an already-installed
# database would otherwise log without the correlation id.
utils.logging.install()


def post_init_hook(env):
    """Create the accounting plumbing the seeded stripe_api provider needs.

    The real work lives on the model so that a `<function>` in
    `data/payment_provider.xml` can invoke exactly the same code on every
    upgrade: `odoo/modules/loading.py:227-230` only calls `post_init_hook` when
    the update operation is 'install', so on an already-installed database this
    hook never fires. See `payment.provider._website_api_setup_stripe_api`.
    """
    env['payment.provider']._website_api_setup_stripe_api()
