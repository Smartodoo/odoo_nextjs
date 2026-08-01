import { redirect } from 'next/navigation';

import { DocumentTable, type DocumentRow } from '../../../components/portal/DocumentTable';
import { OdooApiError } from '../../../lib/odoo';
import { fetchOrders } from '../../../lib/portal';

export default async function OrdersPage() {
  let page;
  try {
    page = await fetchOrders();
  } catch (error) {
    // 401 means "no session", not "no orders". Rendering the empty state here
    // would tell a logged-out visitor they have never ordered anything.
    if (error instanceof OdooApiError && error.status === 401) {
      redirect('/login?next=/account/orders');
    }
    throw error;
  }

  const rows: DocumentRow[] = page.items.map((order) => ({
    id: order.id,
    name: order.name,
    href: `/account/orders/${order.id}`,
    pdfHref: `/api/v1/portal/orders/${order.id}/pdf`,
    date: order.date_order,
    status: order.state,
    amount: order.amount_total,
    currency: order.currency,
  }));

  return (
    <section data-testid="orders-page">
      <h2>Orders</h2>
      <DocumentTable rows={rows} emptyMessage="You have no confirmed orders yet." />
    </section>
  );
}
