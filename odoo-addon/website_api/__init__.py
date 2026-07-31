from . import models
from . import controllers
from . import utils


def post_init_hook(env):
    """Create the accounting plumbing the seeded stripe_api provider needs.

    The real work lives on the model so that a `<function>` in
    `data/payment_provider.xml` can invoke exactly the same code on every
    upgrade: `odoo/modules/loading.py:227-230` only calls `post_init_hook` when
    the update operation is 'install', so on an already-installed database this
    hook never fires. See `payment.provider._website_api_setup_stripe_api`.
    """
    env['payment.provider']._website_api_setup_stripe_api()
