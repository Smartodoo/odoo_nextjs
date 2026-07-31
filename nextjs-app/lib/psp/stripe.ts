import { verifySignature } from './signature';
import type { CreatedIntent, PspDriver, PspEvent } from './types';

const API = 'https://api.stripe.com/v1';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required when PSP_DRIVER=stripe`);
  return value;
}

export const stripeDriver: PspDriver = {
  name: 'stripe',

  async createIntent({ amountMinor, currency, orderRef, txReference }): Promise<CreatedIntent> {
    // Form-encoded is what Stripe's own SDK sends; using fetch directly avoids
    // the dependency without changing a byte on the wire.
    const body = new URLSearchParams({
      amount: String(amountMinor),
      currency: currency.toLowerCase(),
      'automatic_payment_methods[enabled]': 'true',
      'metadata[order_ref]': orderRef,
      'metadata[tx_reference]': txReference,
    });

    const response = await fetch(`${API}/payment_intents`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${requiredEnv('STRIPE_SECRET_KEY')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        // Stripe de-duplicates retries on this key. The tx reference is unique
        // per order attempt, so a retried create cannot double-charge.
        'Idempotency-Key': txReference,
      },
      body,
    });

    if (!response.ok) {
      throw new Error(`stripe: create intent failed (${response.status})`);
    }
    const intent = (await response.json()) as { id: string; client_secret: string };
    return { clientSecret: intent.client_secret, providerReference: intent.id };
  },

  parseWebhook(rawBody, signatureHeader) {
    if (!verifySignature(rawBody, signatureHeader, requiredEnv('STRIPE_WEBHOOK_SECRET'))) {
      return null;
    }
    const event = JSON.parse(rawBody) as {
      id: string;
      type: PspEvent['type'];
      data: { object: { id: string; amount_received?: number; amount?: number; currency: string } };
    };
    const intent = event.data.object;
    return {
      id: event.id,
      type: event.type,
      providerReference: intent.id,
      // amount_received is what actually settled; amount is the requested
      // figure and is only a fallback for the failure events.
      capturedAmountMinor: intent.amount_received ?? intent.amount ?? 0,
      capturedCurrency: intent.currency.toUpperCase(),
    };
  },

  publicConfig() {
    return { publishableKey: requiredEnv('STRIPE_PUBLISHABLE_KEY') };
  },
};
