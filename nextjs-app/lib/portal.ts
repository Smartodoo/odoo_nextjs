import { odooFetch } from './odoo';

/**
 * Portal reads.
 *
 * Every call forwards the session cookie and is uncached — `forwardSession:
 * true` sets `cache: 'no-store'` in lib/odoo.ts. Never add a `tags` option
 * here: a single cached entry would be served to a second customer, and the
 * whole authorization model of this slice lives in the cookie.
 */

export type OrderListItem = {
  id: number;
  name: string;
  state: string;
  date_order: string | null;
  amount_total: number;
  currency: string;
};

export type DocumentLine = {
  id: number;
  label: string;
  /** false on a real line; 'line_section' / 'line_note' on a heading. */
  display_type: string | false;
  quantity: number;
  price_unit: number;
  price_subtotal: number;
  price_total: number;
};

export type OrderDetail = OrderListItem & {
  amount_untaxed: number;
  amount_tax: number;
  lines: DocumentLine[];
};

export type InvoiceListItem = {
  id: number;
  name: string;
  move_type: string;
  state: string;
  payment_state: string;
  invoice_date: string | null;
  invoice_date_due: string | null;
  amount_total: number;
  amount_residual: number;
  currency: string;
};

export type InvoiceDetail = InvoiceListItem & {
  amount_untaxed: number;
  amount_tax: number;
  lines: DocumentLine[];
};

export type Page<T> = { items: T[]; next_cursor: number | null };

function withCursor(path: string, cursor?: number) {
  return cursor ? `${path}?cursor=${cursor}` : path;
}

export function fetchOrders(cursor?: number) {
  return odooFetch<Page<OrderListItem>>(withCursor('/api/v1/portal/orders', cursor), {
    forwardSession: true,
  });
}

export function fetchQuotations(cursor?: number) {
  return odooFetch<Page<OrderListItem>>(withCursor('/api/v1/portal/quotations', cursor), {
    forwardSession: true,
  });
}

export function fetchInvoices(cursor?: number) {
  return odooFetch<Page<InvoiceListItem>>(withCursor('/api/v1/portal/invoices', cursor), {
    forwardSession: true,
  });
}

export function fetchOrder(id: number) {
  return odooFetch<OrderDetail>(`/api/v1/portal/orders/${id}`, { forwardSession: true });
}

export function fetchInvoice(id: number) {
  return odooFetch<InvoiceDetail>(`/api/v1/portal/invoices/${id}`, { forwardSession: true });
}
