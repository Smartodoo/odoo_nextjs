import { redirect } from 'next/navigation';

import { DocumentTable, type DocumentRow } from '../../../components/portal/DocumentTable';
import { OdooApiError } from '../../../lib/odoo';
import { fetchQuotations } from '../../../lib/portal';

export default async function QuotationsPage() {
  let page;
  try {
    page = await fetchQuotations();
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 401) {
      redirect('/login?next=/account/quotations');
    }
    throw error;
  }

  // A quotation IS a sale.order, so it shares the order detail route and the
  // order report. Only the list endpoint differs.
  const rows: DocumentRow[] = page.items.map((quote) => ({
    id: quote.id,
    name: quote.name,
    href: `/account/orders/${quote.id}`,
    pdfHref: `/api/v1/portal/orders/${quote.id}/pdf`,
    date: quote.date_order,
    status: quote.state,
    amount: quote.amount_total,
    currency: quote.currency,
  }));

  return (
    <section data-testid="quotations-page">
      <h2>Quotations</h2>
      <DocumentTable rows={rows} emptyMessage="You have no open quotations." />
    </section>
  );
}
