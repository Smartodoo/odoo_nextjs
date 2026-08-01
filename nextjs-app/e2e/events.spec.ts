import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo,
  callKw,
  createPage,
  createPortalUser,
  deletePagesBySlug,
  deleteUsersByLogin,
  getConfigParam,
  pageContent,
  setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

/**
 * Two flows that only existed as unit tests before:
 *
 * 1. The multi-slot registration loop — the API exposed slot_id acceptance
 *    since Slice 4, but nothing proved a browser can LEARN the slots, pick
 *    one, and end up registered on it.
 * 2. The media-library delete lifecycle — the referential guard (409 while a
 *    page references the image, delete after the reference is gone) through
 *    the real session/CSRF stack rather than HttpCase.
 */

const PORTAL_LOGIN = 'e2e-events-portal@example.com';
const PORTAL_PASSWORD = 'e2e-events-pw-1';
const EDITOR_LOGIN = process.env.ODOO_LOGIN ?? 'admin';
const EDITOR_PASSWORD = process.env.ODOO_PASSWORD ?? 'admin';
const EVENT_NAME = 'E2E Slot Workshop';
const MEDIA_PAGE_SLUG = 'e2e-media-holder';
const ORIGINS_PARAM = 'website_api.allowed_origins';

let odoo: APIRequestContext;
let originalOrigins: string | false;
let eventId: number;
let slotIds: number[];
let eventSlug: string;

async function signIn(page: Page, login: string, password: string) {
  await page.goto('/login');
  await page.getByTestId('login-input').fill(login);
  await page.getByTestId('password-input').fill(password);
  await page.getByTestId('login-submit').click();
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const response = await fetch('/api/v1/me', {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          return Boolean((await response.json())?.data?.authenticated);
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
}

/** The double-submit header, read from the browser context's cookie jar. */
async function csrfToken(page: Page): Promise<string> {
  const cookies = await page.context().cookies();
  const token = cookies.find((cookie) => cookie.name === 'csrf_token')?.value;
  expect(token, 'the CSRF cookie was never seeded').toBeTruthy();
  return token!;
}

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);

  await deleteUsersByLogin(odoo, PORTAL_LOGIN);
  await createPortalUser(odoo, {
    name: 'E2E Events Portal',
    login: PORTAL_LOGIN,
    email: PORTAL_LOGIN,
    password: PORTAL_PASSWORD,
  });

  // An event running yesterday..tomorrow: Odoo constrains every slot INSIDE
  // the event range, so tomorrow's slots need the range to reach tomorrow.
  const day = 24 * 60 * 60 * 1000;
  const fmt = (ts: number) => new Date(ts).toISOString().slice(0, 19).replace('T', ' ');
  eventId = await callKw<number>(odoo, 'event.event', 'create', [{
    name: EVENT_NAME,
    date_begin: fmt(Date.now() - day),
    date_end: fmt(Date.now() + 2 * day),
    website_published: true,
    is_multi_slots: true,
  }]);
  await callKw(odoo, 'event.event.ticket', 'create', [
    { name: 'E2E Slot Free', event_id: eventId, price: 0 },
  ]);
  const tomorrow = new Date(Date.now() + day).toISOString().slice(0, 10);
  slotIds = await Promise.all([
    callKw<number>(odoo, 'event.slot', 'create', [
      { event_id: eventId, date: tomorrow, start_hour: 9, end_hour: 12 }]),
    callKw<number>(odoo, 'event.slot', 'create', [
      { event_id: eventId, date: tomorrow, start_hour: 14, end_hour: 17 }]),
  ]);
  eventSlug = `${EVENT_NAME.toLowerCase().replace(/ /g, '-')}-${eventId}`;
});

test.afterAll(async () => {
  // Registrations first: an event with attendees refuses unlink. Slots
  // cascade with the event.
  const registrations = await callKw<number[]>(odoo, 'event.registration', 'search', [
    [['event_id', '=', eventId]],
  ]);
  if (registrations.length) {
    await callKw(odoo, 'event.registration', 'unlink', [registrations]);
  }
  await callKw(odoo, 'event.event', 'unlink', [[eventId]]);
  await deleteUsersByLogin(odoo, PORTAL_LOGIN);
  await deletePagesBySlug(odoo, [MEDIA_PAGE_SLUG]);
  await setConfigParam(odoo, ORIGINS_PARAM, originalOrigins === false ? null : originalOrigins);
  await odoo.dispose();
});

test('a visitor picks a slot and registers onto exactly that slot', async ({ page }) => {
  await signIn(page, PORTAL_LOGIN, PORTAL_PASSWORD);
  await page.goto(`/events/${eventSlug}`);
  await expect(page.getByTestId('event-title')).toHaveText(EVENT_NAME);

  // The button is DISABLED until a session is chosen — the 422 slot_required
  // answer is the server backstop, not the interaction the user sees.
  const button = page.getByTestId('register-button').first();
  await expect(button).toBeDisabled();

  await page.getByTestId('register-slot').selectOption(String(slotIds[1]));
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByTestId('register-done')).toBeVisible();

  // Not merely "the UI said so": Odoo holds a registration pinned to the
  // chosen slot for the signed-in partner.
  const rows = await callKw<{ event_slot_id: [number, string] }[]>(
    odoo, 'event.registration', 'search_read', [
      [['event_id', '=', eventId], ['state', '!=', 'cancel']],
      ['event_slot_id'],
    ]);
  expect(rows).toHaveLength(1);
  expect(rows[0].event_slot_id[0]).toBe(slotIds[1]);
});

test('media delete is refused while a page references the image, allowed after', async ({ page }) => {
  await signIn(page, EDITOR_LOGIN, EDITOR_PASSWORD);
  const token = await csrfToken(page);
  const headers = { 'X-CSRF-Token': token, Origin: BASE_URL };

  const upload = await page.request.post('/api/v1/media', {
    headers,
    multipart: {
      file: {
        name: 'e2e-delete-probe.png',
        mimeType: 'image/png',
        buffer: readFileSync(join(__dirname, 'fixtures/pixel.png')),
      },
    },
  });
  expect(upload.status(), await upload.text()).toBe(200);
  const attachmentId = (await upload.json()).data.id as number;

  // Reference it from a REAL page. The url/id pairing is load-bearing: the
  // validator rejects a /web/image URL whose id differs from attachment_id,
  // because the delete-time scan checks one image while the page renders
  // the other.
  await createPage(odoo, {
    name: 'E2E Media Holder',
    slug: MEDIA_PAGE_SLUG,
    is_published: false,
    draft_json: pageContent([
      {
        type: 'image_text',
        props: {
          title: 'Holder',
          html: '<p>keeps the image referenced</p>',
          image: {
            attachment_id: attachmentId,
            url: `/web/image/${attachmentId}`,
            alt: 'probe',
          },
          side: 'left',
        },
      },
    ]),
  });

  const refused = await page.request.delete(`/api/v1/media/${attachmentId}`, { headers });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error.code).toBe('attachment_in_use');

  // Drop the reference; the same delete must now succeed, and a repeat 404s.
  await deletePagesBySlug(odoo, [MEDIA_PAGE_SLUG]);
  const deleted = await page.request.delete(`/api/v1/media/${attachmentId}`, { headers });
  expect(deleted.status(), await deleted.text()).toBe(200);
  const gone = await page.request.delete(`/api/v1/media/${attachmentId}`, { headers });
  expect(gone.status()).toBe(404);
});
