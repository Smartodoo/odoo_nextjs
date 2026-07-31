import { randomUUID } from 'node:crypto';

import { verifySignature } from './signature';
import type { CreatedIntent, PspDriver, PspEvent } from './types';

/**
 * What each fake intent was AUTHORIZED for.
 *
 * A real PSP can only capture what the intent authorized — the browser does not
 * get to name the figure at confirmation time. Modelling that is not decoration:
 * without it the amount handed to `createIntent` vanishes, and a bug that
 * created the intent for the wrong amount would be invisible to every test,
 * because the captured amount would come from the caller instead. Measured:
 * with this map absent, mutating create-intent to read the amount from the
 * request body left the whole e2e suite green.
 *
 * Process-local by design. The fake driver never runs in a multi-process
 * deployment; PSP_DRIVER=stripe is what production selects.
 */
const authorizations = new Map<string, { amountMinor: number; currency: string }>();

export function fakeAuthorization(providerReference: string) {
  return authorizations.get(providerReference);
}

/**
 * Offline driver for development and the e2e gate.
 *
 * It is NOT a stub of the verification path: it signs its events with the same
 * signPayload/verifySignature pair the Stripe driver uses, so the webhook route
 * runs its real signature check in tests. What it fakes is only the network
 * round-trip to the PSP and the hosted card form.
 *
 * Enabled by default; PSP_DRIVER=stripe selects the real one.
 */
export const fakeDriver: PspDriver = {
  name: 'fake',

  async createIntent({ orderRef, amountMinor, currency }): Promise<CreatedIntent> {
    const id = `pi_fake_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    authorizations.set(id, { amountMinor, currency });
    return { clientSecret: `${id}_secret_${orderRef}`, providerReference: id };
  },

  parseWebhook(rawBody, signatureHeader) {
    const secret = process.env.PSP_WEBHOOK_SECRET ?? 'whsec_fake';
    if (!verifySignature(rawBody, signatureHeader, secret)) return null;
    return JSON.parse(rawBody) as PspEvent;
  },

  publicConfig() {
    return { driver: 'fake' };
  },
};
