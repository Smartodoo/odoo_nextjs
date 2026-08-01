import Link from 'next/link';

import { formatMoney } from '../../lib/money';

export type DocumentRow = {
  id: number;
  name: string;
  href: string;
  pdfHref: string;
  date: string | null;
  status: string;
  amount: number;
  currency: string;
};

export function DocumentTable({
  rows,
  emptyMessage,
}: {
  rows: DocumentRow[];
  emptyMessage: string;
}) {
  if (!rows.length) {
    return <p data-testid="document-empty">{emptyMessage}</p>;
  }
  return (
    <table data-testid="document-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead>
        <tr>
          <th style={{ textAlign: 'left' }}>Reference</th>
          <th style={{ textAlign: 'left' }}>Date</th>
          <th style={{ textAlign: 'left' }}>Status</th>
          <th style={{ textAlign: 'right' }}>Total</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id} data-testid="document-row" data-document-id={row.id}>
            <td>
              <Link href={row.href} prefetch={false} data-testid="document-link">
                {row.name}
              </Link>
            </td>
            <td>{row.date ?? '—'}</td>
            <td data-testid="document-status">{row.status}</td>
            {/* formatMoney FORMATS a number Odoo produced, using a currency
                code Odoo produced. No arithmetic happens in TypeScript. */}
            <td style={{ textAlign: 'right' }}>{formatMoney(row.amount, row.currency)}</td>
            <td>
              <a href={row.pdfHref} data-testid="document-pdf">
                PDF
              </a>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
