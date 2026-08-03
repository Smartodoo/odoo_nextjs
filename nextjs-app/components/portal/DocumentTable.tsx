import Link from 'next/link';

import { formatDate } from '../../lib/date';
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
    return (
      <p data-testid="document-empty" className="rounded-xl border border-hairline p-8 text-center text-sm opacity-70">
        {emptyMessage}
      </p>
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border border-hairline">
      <table data-testid="document-table" className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-hairline text-left">
            <th className="kicker px-4 py-3">Reference</th>
            <th className="kicker px-4 py-3">Date</th>
            <th className="kicker px-4 py-3">Status</th>
            <th className="kicker px-4 py-3 text-right">Total</th>
            <th className="px-4 py-3" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              data-testid="document-row"
              data-document-id={row.id}
              className="border-b border-hairline last:border-b-0 transition hover:bg-[color-mix(in_srgb,currentColor_4%,transparent)]"
            >
              <td className="px-4 py-3">
                <Link href={row.href} prefetch={false} data-testid="document-link"
                  className="link-editorial font-medium">
                  {row.name}
                </Link>
              </td>
              <td className="px-4 py-3 opacity-70">{formatDate(row.date)}</td>
              <td className="px-4 py-3" data-testid="document-status">
                <span className="rounded-full border border-hairline px-2.5 py-0.5 text-xs capitalize">
                  {row.status}
                </span>
              </td>
              {/* formatMoney FORMATS a number Odoo produced, using a currency
                  code Odoo produced. No arithmetic happens in TypeScript. */}
              <td className="px-4 py-3 text-right tabular-nums">{formatMoney(row.amount, row.currency)}</td>
              <td className="px-4 py-3 text-right">
                <a href={row.pdfHref} data-testid="document-pdf"
                  className="text-xs underline underline-offset-4 opacity-70 hover:opacity-100">
                  PDF
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
