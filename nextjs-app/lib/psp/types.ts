export interface CreatedIntent {
  /** Opaque handle the browser needs to complete the payment. */
  clientSecret: string;
  /** The PSP's own identifier for this intent. NEVER sent to the browser. */
  providerReference: string;
}

export interface PspEvent {
  id: string;
  type: 'payment_intent.succeeded' | 'payment_intent.payment_failed' | 'payment_intent.canceled';
  providerReference: string;
  capturedAmountMinor: number;
  capturedCurrency: string;
}

export interface PspDriver {
  readonly name: 'stripe' | 'fake';
  /**
   * @param args.amountMinor integer minor units, computed by ODOO. Never derived here.
   */
  createIntent(args: {
    amountMinor: number;
    currency: string;
    orderRef: string;
    txReference: string;
  }): Promise<CreatedIntent>;
  /** Verify and parse a webhook delivery. Returns null when the signature fails. */
  parseWebhook(rawBody: string, signatureHeader: string): PspEvent | null;
  /** Public config the browser needs to render the payment UI. */
  publicConfig(): Record<string, string>;
}
