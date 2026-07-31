/**
 * Display formatting for amounts Odoo already computed.
 *
 * This file FORMATS; it never does arithmetic. Odoo is the pricing oracle
 * (locked decision) — every tax, pricelist and promotion is decided by a real
 * sale.order, and the number that arrives here is final. Adding, discounting
 * or converting any of it in TypeScript would fork the source of truth.
 *
 * The currency CODE always comes from the API alongside the amount, because
 * the amount's currency is a property of the amount: the anonymous catalogue
 * price is in the company currency while a logged-in customer's price follows
 * their pricelist, and those can differ. Hardcoding a symbol would silently
 * mislabel the converted one.
 */

/** Cached per code+locale: constructing an Intl.NumberFormat is not free and
 *  a product grid formats it once per row. */
const formatters = new Map<string, Intl.NumberFormat>();

function formatterFor(currency: string, locale?: string): Intl.NumberFormat | null {
  const key = `${locale ?? ''}|${currency}`;
  const cached = formatters.get(key);
  if (cached) return cached;
  try {
    const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency });
    formatters.set(key, formatter);
    return formatter;
  } catch {
    // An unknown or empty code throws RangeError. A price is too important to
    // drop, so the caller falls back to a bare number rather than rendering
    // nothing — and never to a guessed symbol.
    return null;
  }
}

/**
 * `1500` + `'USD'` -> `'$1,500.00'`, localised to the reader.
 *
 * `locale` is left undefined by default so the runtime picks it up. On the
 * server that is the Node default, which keeps prerendered HTML stable rather
 * than varying per visitor — the amount and the code are identical either way,
 * only the symbol placement and separators differ.
 */
export function formatMoney(
  amount: number | null | undefined,
  currency: string | null | undefined,
  locale?: string,
): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '';
  const formatter = currency ? formatterFor(currency, locale) : null;
  // toFixed, not a rounding decision: Odoo already rounded to the currency's
  // precision, this only renders the digits it sent.
  return formatter ? formatter.format(amount) : amount.toFixed(2);
}
