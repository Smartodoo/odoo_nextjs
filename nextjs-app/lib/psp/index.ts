import { fakeDriver } from './fake';
import { stripeDriver } from './stripe';
import type { PspDriver } from './types';

export function psp(): PspDriver {
  return process.env.PSP_DRIVER === 'stripe' ? stripeDriver : fakeDriver;
}

export * from './types';
