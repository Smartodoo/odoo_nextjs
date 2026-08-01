import { redirect } from 'next/navigation';

import { DocumentTable, type DocumentRow } from '../../../components/portal/DocumentTable';
import { OdooApiError } from '../../../lib/odoo';
import { fetchInvoices } from '../../../lib/portal';

export default async function InvoicesPage() {
  let page;
  try {
    page = await fetchInvoices();
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 401) {
      redirect('/login?next=/account/invoices');
    }
    throw error;
  }

  const rows: DocumentRow[] = page.items.map((invoice) => ({
    id: invoice.id,
    name: invoice.name,
    href: `/account/invoices/${invoice.id}`,
    pdfHref: `/api/v1/portal/invoices/${invoice.id}/pdf`,
    date: invoice.invoice_date,
    // payment_state, not state: every invoice the rule lets through is
    // already posted, so "posted" would say nothing a customer cares about.
    status: invoice.payment_state,
    amount: invoice.amount_total,
    currency: invoice.currency,
  }));

  return (
    <section data-testid="invoices-page">
      <h2>Invoices</h2>
      <DocumentTable rows={rows} emptyMessage="You have no invoices yet." />
    </section>
  );
}
