import { randomUUID } from 'node:crypto';

import { verifySignature } from './signature';
import type { CreatedIntent, PspDriver, PspEvent } from './types';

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

  async createIntent({ orderRef }): Promise<CreatedIntent> {
    const id = `pi_fake_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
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
