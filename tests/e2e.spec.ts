import { test, expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE_URL = process.env.TEST_BASE_URL ?? 'http://localhost:3100';
const TEST_VIDEO_URL = 'https://www.youtube.com/watch?v=A0MvK-MhrAc';
const SETUP_CODE = 'TEST-SETUP-CODE';
const DB_PATH = process.env.REELGATE_TEST_DB ?? path.join(process.cwd(), '.test-artifacts/data/reelgate.db');

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function tokenFromLink(url: string): string {
  const match = /#(.+)$/.exec(url);
  if (!match) throw new Error(`No fragment token in ${url}`);
  return match[1];
}

interface ParentFixture {
  context: BrowserContext;
  page: Page;
  cdp: import('@playwright/test').CDPSession;
}

async function createParentContext(browser: Browser): Promise<ParentFixture> {
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { context, page, cdp };
}

function collectRequests(page: Page): string[] {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  return requests;
}

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

function assertOnlySameOrigin(requests: string[]): void {
  const external = requests.filter(
    (url) => !url.startsWith(BASE_URL) && !url.startsWith('blob:') && !url.startsWith('data:'),
  );
  expect(external).toEqual([]);
  expect(requests.some((url) => /youtube|googlevideo|ytimg|\/companion/i.test(url))).toBe(false);
}

async function ensureMoreSettingsOpen(form: Locator): Promise<void> {
  const lifetime = form.getByLabel('Link lifetime');
  if (!(await lifetime.isVisible())) {
    await form.locator('details.more-settings summary').click();
    await expect(lifetime).toBeVisible();
  }
}

async function getVideoState(page: Page) {
  return page.evaluate(() => {
    const video = document.querySelector('video');
    if (!video) return null;
    return {
      currentTime: video.currentTime,
      paused: video.paused,
      readyState: video.readyState,
      error: video.error?.code ?? null,
    };
  });
}

test.describe.configure({ mode: 'serial' });

let parent: ParentFixture;
let childContext: BrowserContext;
let childPage: Page;
let ticket1Url = '';
let ticket1Token = '';
let grant1Id = 0;
let videoTitle = '';
let childSessionKey = '';
let ticket1Requests: string[] = [];
let childErrors: string[] = [];

test('parent setup, passkey sign-in, approval defaults, and hashed link storage', async ({ browser }) => {
  parent = await createParentContext(browser);
  const { page } = parent;

  await page.goto('/parent');
  await expect(page.getByRole('heading', { name: 'Create your parent passkey' })).toBeVisible();
  await page.getByLabel('Setup code').fill(SETUP_CODE);
  await page.getByRole('button', { name: 'Create parent passkey' }).click();

  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();
  await expect(page.getByText('1 parent passkey registered')).toBeVisible();

  const form = page.locator('form.approve-panel');
  await expect(form.getByLabel('Link lifetime')).toBeHidden();
  await form.locator('details.more-settings summary').click();
  await expect(form.getByLabel('Link lifetime')).toBeVisible();
  await expect(form.getByRole('checkbox', { name: /High quality/ })).not.toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Show description/ })).not.toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Show comments/ })).not.toBeChecked();
  await expect(form.getByLabel('Link lifetime')).toHaveValue('7');

  // Options are remembered in localStorage across reloads and sign-ins.
  await form.getByLabel('Link lifetime').fill('9');
  await form.getByRole('checkbox', { name: /High quality/ }).check();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();
  await expect(form.getByLabel('Link lifetime')).toHaveValue('9');
  await expect(form.getByRole('checkbox', { name: /High quality/ })).toBeChecked();
  await form.getByLabel('Link lifetime').fill('7');
  await form.getByRole('checkbox', { name: /High quality/ }).uncheck();

  // Sign out and back in with the registered passkey.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Parent sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();

  await form.getByLabel('Video link').fill(TEST_VIDEO_URL);
  await form.getByRole('button', { name: 'Approve and create link' }).click();

  await expect(page.locator('.ticket')).toBeVisible();
  await expect(page.locator('.ticket-kicker')).toHaveText('Private link ready');
  ticket1Url = await page.locator('.ticket-link').inputValue();
  expect(ticket1Url).toMatch(new RegExp(`^${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/w/#[A-Za-z0-9_-]{40,}$`));
  ticket1Token = tokenFromLink(ticket1Url);
  videoTitle = (await page.locator('.ticket h2').textContent())?.trim() ?? '';
  expect(videoTitle.length).toBeGreaterThan(3);

  await expect(form.getByRole('checkbox', { name: /High quality/ })).not.toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Show description/ })).not.toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Show comments/ })).not.toBeChecked();
  await expect(page.locator('form.approve-panel').getByLabel('Link lifetime')).toHaveValue('7');

  const card = page.locator('.video-card').first();
  await expect(card.getByRole('heading', { level: 3, name: videoTitle })).toBeVisible();
  await expect(card.getByText('High quality off')).toBeVisible();
  await expect(card.getByText('Description off')).toBeVisible();
  await expect(card.getByText('Comments off')).toBeVisible();
  await expect(card.getByText('Active')).toBeVisible();
  await expect(card.getByRole('link', { name: videoTitle })).toHaveAttribute('href', ticket1Url);

  const db = new DatabaseSync(DB_PATH);
  const grant = db.prepare('SELECT * FROM grants ORDER BY id DESC LIMIT 1').get() as Record<string, unknown>;
  db.close();
  expect(grant.token_hash).toBe(sha256(ticket1Token));
  expect(grant.token_hash).not.toBe(ticket1Token);
  grant1Id = Number(grant.id);
  const lifetime = Number(grant.lifetime_seconds);
  expect(lifetime).toBe(7 * 24 * 60 * 60);
});

test('child sees one strict fullscreen-ready player with no external requests or parent controls', async ({ browser }) => {
  childContext = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 1280, height: 900 },
  });
  childPage = await childContext.newPage();
  childErrors = collectConsoleErrors(childPage);
  ticket1Requests = collectRequests(childPage);

  await childPage.goto(ticket1Url);
  await expect(childPage.getByRole('heading', { name: videoTitle })).toBeVisible();
  await expect(childPage.locator('.description-box')).toHaveCount(0);
  await expect(childPage.locator('.comments-box')).toHaveCount(0);
  await expect(childPage.locator('.parent-footer')).toHaveCount(0);

  const playButton = childPage.getByRole('button', { name: 'Play video' });
  await expect(playButton).toBeVisible();
  await playButton.click();

  await expect.poll(async () => (await getVideoState(childPage))?.currentTime ?? 0, {
    timeout: 60_000,
    intervals: [1000],
  }).toBeGreaterThan(1.2);

  const state = await getVideoState(childPage);
  expect(state).not.toBeNull();
  expect(state?.paused).toBe(false);
  expect(state?.error).toBeNull();

  // Seek well past the ~60s point where bad YouTube tokens used to fail.
  await childPage.locator('.timeline').evaluate((element, value) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, 120);
  await expect.poll(async () => (await getVideoState(childPage))?.currentTime ?? 0, {
    timeout: 60_000,
    intervals: [1000],
  }).toBeGreaterThan(121);
  const afterSeek = await getVideoState(childPage);
  expect(afterSeek?.paused).toBe(false);
  expect(afterSeek?.error).toBeNull();

  childSessionKey = (await childPage.evaluate(() => window.sessionStorage.getItem('reelgate:sessionKey'))) ?? '';
  expect(childSessionKey.length).toBeGreaterThan(20);

  const manifest = await childPage.evaluate(async (key) => {
    const response = await fetch(`/media/${encodeURIComponent(key)}/manifest.mpd?mode=webm`);
    const hifi = await fetch(`/media/${encodeURIComponent(key)}/manifest.mpd?mode=webm&hifi=1`);
    return { status: response.status, text: await response.text(), hifiStatus: hifi.status };
  }, childSessionKey);
  expect(manifest.status).toBe(200);
  expect(manifest.text).toContain(`/media/${encodeURIComponent(childSessionKey)}/t/`);
  expect(manifest.text).not.toMatch(/googlevideo|youtube|companion/i);
  expect(manifest.text).not.toContain('height="1440"');
  expect(manifest.text).not.toContain('height="2160"');
  expect(manifest.hifiStatus).toBe(403);

  await expect(childPage.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(childPage.getByRole('button', { name: 'Enter fullscreen' })).toBeVisible();

  // Wake controls and verify the fullscreen button works while playing.
  await childPage.mouse.move(640, 420);
  await childPage.getByRole('button', { name: 'Enter fullscreen' }).click();
  await expect.poll(async () => childPage.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await childPage.getByRole('button', { name: 'Exit fullscreen' }).click();
  await expect.poll(async () => childPage.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);

  assertOnlySameOrigin(ticket1Requests);
  const domLinks = await childPage.evaluate(() =>
    Array.from(document.querySelectorAll('a')).map((a) => (a as HTMLAnchorElement).href),
  );
  expect(domLinks).toEqual([]);
  expect(await childPage.locator('img').count()).toBe(0);
  expect(childErrors.filter((message) => /Content Security Policy|pageerror/i.test(message))).toEqual([]);
});

test('parent footer actions require a fresh passkey, extend by lifetime, and revoke future access', async () => {
  const { page } = parent;
  await page.goto(ticket1Url);
  await expect(page.getByRole('heading', { name: videoTitle })).toBeVisible();
  await expect(page.locator('.parent-footer')).toBeVisible();

  // A signed-in session alone must not be able to mutate without fresh passkey confirmation.
  const directBefore = await page.evaluate(async (grantId) => {
    const response = await fetch(`/api/parent/grants/${grantId}/revoke`, { method: 'POST' });
    return { status: response.status, body: await response.json().catch(() => null) };
  }, grant1Id);
  expect(directBefore.status).toBe(403);
  expect(directBefore.body?.code).toBe('step_up_required');

  const expiryBefore = await page.evaluate(async () => {
    const key = window.sessionStorage.getItem('reelgate:sessionKey');
    const response = await fetch(`/api/watch/state?key=${encodeURIComponent(key ?? '')}`);
    return ((await response.json()) as { grant: { expiresAt: number } }).grant.expiresAt;
  });

  await page.getByRole('button', { name: 'Extend by 7 days' }).click();
  await expect(page.locator('.parent-footer-status[role="status"]')).toContainText('Link extended until');

  const expiryAfter = await page.evaluate(async () => {
    const key = window.sessionStorage.getItem('reelgate:sessionKey');
    const response = await fetch(`/api/watch/state?key=${encodeURIComponent(key ?? '')}`);
    return ((await response.json()) as { grant: { expiresAt: number } }).grant.expiresAt;
  });
  expect(Math.abs(expiryAfter - expiryBefore - 7 * 24 * 60 * 60 * 1000)).toBeLessThan(5000);

  // Confirmation is single-use: another mutation still needs a new passkey assertion.
  const directAfter = await page.evaluate(async (grantId) => {
    const response = await fetch(`/api/parent/grants/${grantId}/revoke`, { method: 'POST' });
    return { status: response.status, body: await response.json().catch(() => null) };
  }, grant1Id);
  expect(directAfter.status).toBe(403);
  expect(directAfter.body?.code).toBe('step_up_required');

  await page.getByRole('button', { name: 'Remove link' }).click();
  await expect(page.getByRole('heading', { name: 'Link removed.' })).toBeVisible();

  // Existing child session is rejected on future requests and the page stops showing the player.
  const childDenied = await childPage.evaluate(async (key) => {
    const state = await fetch(`/api/watch/state?key=${encodeURIComponent(key)}`);
    const media = await fetch(`/media/${encodeURIComponent(key)}/manifest.mpd?mode=webm`);
    return { state: state.status, media: media.status };
  }, childSessionKey);
  expect(childDenied.state).toBe(410);
  expect(childDenied.media).toBe(410);

  await expect(childPage.getByRole('heading', { name: "This link isn't active." })).toBeVisible({ timeout: 25_000 });
});

test('optional description and on-demand comments are sanitized, new links work, and expiry is enforced', async ({ browser }) => {
  const { page } = parent;
  await page.goto('/parent');
  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();

  const form = page.locator('form.approve-panel');
  await ensureMoreSettingsOpen(form);
  await form.getByLabel('Video link').fill(TEST_VIDEO_URL);
  await form.getByRole('checkbox', { name: /High quality/ }).check();
  await form.getByRole('checkbox', { name: /Show description/ }).check();
  await form.getByRole('checkbox', { name: /Show comments/ }).check();
  await form.getByRole('button', { name: 'Approve and create link' }).click();

  await expect(page.locator('.ticket')).toBeVisible();
  await expect.poll(async () => page.locator('.ticket-link').inputValue()).not.toBe(ticket1Url);
  const ticket2Url = await page.locator('.ticket-link').inputValue();
  // Options stay remembered after approval and after a reload.
  await expect(form.getByRole('checkbox', { name: /High quality/ })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Show description/ })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Show comments/ })).toBeChecked();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();
  await ensureMoreSettingsOpen(form);
  await expect(form.getByRole('checkbox', { name: /High quality/ })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Show description/ })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Show comments/ })).toBeChecked();
  await form.getByRole('checkbox', { name: /High quality/ }).uncheck();
  await form.getByRole('checkbox', { name: /Show description/ }).uncheck();
  await form.getByRole('checkbox', { name: /Show comments/ }).uncheck();

  const card2 = page.locator('.video-card', { hasText: 'Description on' });
  await expect(card2).toBeVisible();
  await expect(card2.getByText('High quality on')).toBeVisible();
  await expect(card2.getByText('Comments on')).toBeVisible();

  const child2Context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 900 } });
  const child2Page = await child2Context.newPage();
  const requests2 = collectRequests(child2Page);
  const errors2 = collectConsoleErrors(child2Page);

  await child2Page.goto(ticket2Url);
  await expect(child2Page.getByRole('heading', { name: videoTitle })).toBeVisible();
  await expect(child2Page.locator('.description-box')).toBeVisible();
  await expect(child2Page.locator('.parent-footer')).toHaveCount(0);

  const key2 = (await child2Page.evaluate(() => window.sessionStorage.getItem('reelgate:sessionKey'))) ?? '';
  expect(key2.length).toBeGreaterThan(20);
  const hifiManifest = await child2Page.evaluate(async (key) => {
    const response = await fetch(`/media/${encodeURIComponent(key)}/manifest.mpd?mode=webm&hifi=1`);
    return { status: response.status, text: await response.text() };
  }, key2);
  expect(hifiManifest.status).toBe(200);
  expect(hifiManifest.text).toContain('height="2160"');
  expect(hifiManifest.text).not.toMatch(/googlevideo|youtube|companion/i);

  const description = await child2Page.locator('.description-box').evaluate((element) => ({
    text: element.textContent ?? '',
    links: element.querySelectorAll('a').length,
    images: element.querySelectorAll('img').length,
  }));
  expect(description.text.length).toBeGreaterThan(30);
  expect(description.links).toBe(0);
  expect(description.images).toBe(0);
  expect(description.text).not.toMatch(/https?:\/\/|www\./i);
  expect(description.text).not.toContain('<');

  const commentsBox = child2Page.locator('.comments-box');
  await expect(commentsBox).toBeVisible();
  await expect(commentsBox.getByRole('button', { name: 'Show comments' })).toBeVisible();
  expect(requests2.some((url) => url.includes('/api/watch/comments'))).toBe(false);

  // Comments load only on demand and must not stop playback or expose links/images.
  await commentsBox.getByRole('button', { name: 'Show comments' }).click();
  await expect(child2Page.locator('.comment').first()).toBeVisible({ timeout: 45_000 });
  const comments = await child2Page.locator('.comments-list').evaluate((element) => ({
    count: element.querySelectorAll('.comment').length,
    links: element.querySelectorAll('a').length,
    images: element.querySelectorAll('img').length,
    text: element.textContent ?? '',
  }));
  expect(comments.count).toBeGreaterThan(0);
  expect(comments.links).toBe(0);
  expect(comments.images).toBe(0);
  expect(comments.text).not.toMatch(/https?:\/\/|www\./i);

  const child2Play = child2Page.getByRole('button', { name: 'Play video' });
  await child2Play.click();
  await expect.poll(async () => (await getVideoState(child2Page))?.currentTime ?? 0, {
    timeout: 45_000,
    intervals: [1000],
  }).toBeGreaterThan(0.6);
  assertOnlySameOrigin(requests2);
  expect(errors2.filter((message) => /Content Security Policy|pageerror/i.test(message))).toEqual([]);

  // Create a second, 1-day link from the dashboard.
  const newLinkInput = card2.getByLabel('New link lifetime in days');
  await newLinkInput.fill('1');
  await card2.getByRole('button', { name: 'Create another link' }).click();
  await expect.poll(async () => page.locator('.ticket-link').inputValue()).not.toBe(ticket2Url);
  const link2Url = await page.locator('.ticket-link').inputValue();
  const token2 = tokenFromLink(link2Url);

  const db = new DatabaseSync(DB_PATH);
  const grant2 = db.prepare('SELECT * FROM grants WHERE token_hash = ?').get(sha256(token2)) as Record<string, unknown> | undefined;
  expect(grant2).toBeTruthy();
  expect(grant2?.token_hash).toBe(sha256(token2));
  expect(Number(grant2?.lifetime_seconds)).toBe(24 * 60 * 60);
  expect(db.prepare('SELECT * FROM grants WHERE token_hash = ?').get(token2)).toBeUndefined();

  // Open the fresh link once so it has an active watch session too.
  const expiringContext = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 900, height: 700 } });
  const expiringPage = await expiringContext.newPage();
  await expiringPage.goto(link2Url);
  await expect(expiringPage.getByRole('heading', { name: videoTitle })).toBeVisible();
  const key3 = (await expiringPage.evaluate(() => window.sessionStorage.getItem('reelgate:sessionKey'))) ?? '';
  expect(key3.length).toBeGreaterThan(20);
  expect(key3).not.toBe((await child2Page.evaluate(() => window.sessionStorage.getItem('reelgate:sessionKey'))) ?? '');

  // Force this fresh link into the past: existing sessions and new redemptions both stop working.
  db.prepare('UPDATE grants SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, Number(grant2?.id));
  db.close();

  const expiredState = await expiringPage.evaluate(async (key) => {
    const response = await fetch(`/api/watch/state?key=${encodeURIComponent(key)}`);
    return response.status;
  }, key3);
  expect(expiredState).toBe(410);
  await expiringContext.close();

  const expiredContext = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 900, height: 700 } });
  const expiredPage = await expiredContext.newPage();
  await expiredPage.goto(link2Url);
  await expect(expiredPage.getByRole('heading', { name: "This link isn't active." })).toBeVisible();
  await expiredContext.close();
  await child2Context.close();
});

test('mobile layouts fit cleanly with touch-sized controls', async ({ browser }) => {
  const { page } = parent;
  // Create a fresh active link for the mobile check.
  await page.goto('/parent');
  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();
  const card2 = page.locator('.video-card', { hasText: 'Description on' });
  await expect(card2).toBeVisible();
  await expect(page.locator('.ticket')).toHaveCount(0);
  await card2.getByLabel('New link lifetime in days').fill('7');
  await card2.getByRole('button', { name: 'Create another link' }).click();
  await expect(page.locator('.ticket')).toBeVisible();
  const mobileLinkUrl = await page.locator('.ticket-link').inputValue();
  expect(mobileLinkUrl).toContain('/w/#');

  const mobileContext = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const mobilePage = await mobileContext.newPage();
  await mobilePage.goto(mobileLinkUrl);
  await expect(mobilePage.getByRole('heading', { name: videoTitle })).toBeVisible();
  await expect(mobilePage.getByRole('button', { name: 'Play video' })).toBeVisible();

  const watchOverflow = await mobilePage.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(watchOverflow.scrollWidth).toBeLessThanOrEqual(watchOverflow.innerWidth + 1);

  const playBox = await mobilePage.getByRole('button', { name: 'Play video' }).boundingBox();
  expect(playBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(playBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  const fullscreenBox = await mobilePage.getByRole('button', { name: 'Enter fullscreen' }).boundingBox();
  expect(fullscreenBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(fullscreenBox?.height ?? 0).toBeGreaterThanOrEqual(44);

  await mobilePage.getByRole('button', { name: 'Play video' }).tap();
  await expect.poll(async () => (await getVideoState(mobilePage))?.currentTime ?? 0, {
    timeout: 45_000,
    intervals: [1000],
  }).toBeGreaterThan(0.8);
  await mobilePage.screenshot({ path: '.test-artifacts/mobile-watch.png', fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/parent');
  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();
  const parentOverflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(parentOverflow.scrollWidth).toBeLessThanOrEqual(parentOverflow.innerWidth + 1);

  const approveBox = await page.getByRole('button', { name: 'Approve and create link' }).boundingBox();
  expect(approveBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(approveBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: '.test-artifacts/mobile-parent.png', fullPage: true });

  // Polish browser preference switches the UI to Polish.
  const polishContext = await browser.newContext({
    baseURL: BASE_URL,
    locale: 'pl-PL',
    viewport: { width: 1280, height: 900 },
  });
  const polishPage = await polishContext.newPage();
  await polishPage.goto(mobileLinkUrl);
  await expect(polishPage.getByRole('heading', { name: videoTitle })).toBeVisible();
  await expect(polishPage.getByRole('button', { name: 'Odtwórz film' })).toBeVisible();
  await polishPage.goto('/parent');
  await expect(polishPage.getByRole('heading', { name: 'Witaj ponownie.' })).toBeVisible();
  await expect(polishPage.getByRole('button', { name: 'Zaloguj się passkey' })).toBeVisible();
  await polishPage.goto('/');
  await expect(polishPage.getByRole('heading', { name: 'Udostępnij jeden film. Nic więcej.' })).toBeVisible();
  await polishContext.close();

  await page.setViewportSize({ width: 1280, height: 900 });
  await mobileContext.close();
});

test('public Instagram approval stores media, plays through an opaque file URL, and remove video deletes it', async ({ browser }) => {
  const { page } = parent;
  await page.goto('/parent');
  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();
  const form = page.locator('form.approve-panel');
  await ensureMoreSettingsOpen(form);
  await form.getByLabel('Video link').fill('https://www.instagram.com/reel/Dd1gQBsCWE8/');
  await expect(form.getByRole('checkbox', { name: /High quality/ })).toBeDisabled();
  await expect(form.getByRole('checkbox', { name: /Show comments/ })).toBeDisabled();
  await form.getByRole('button', { name: 'Approve and create link' }).click();

  await expect(page.locator('.ticket')).toBeVisible({ timeout: 90_000 });
  const ticketUrl = await page.locator('.ticket-link').inputValue();
  expect(ticketUrl).toMatch(/\/w\/#[A-Za-z0-9_-]{40,}$/);
  const ticketTitle = (await page.locator('.ticket h2').textContent())?.trim() ?? '';
  expect(ticketTitle.length).toBeGreaterThan(3);

  const card = page.locator('.video-card').filter({ hasText: 'Instagram' }).first();
  await expect(card).toBeVisible();
  await expect(card.getByRole('link', { name: ticketTitle })).toHaveAttribute('href', ticketUrl);
  await expect(card.getByText('Comments off')).toBeVisible();
  await expect(card.getByText(/Stored \d/)).toBeVisible();

  const db = new DatabaseSync(DB_PATH);
  const row = db.prepare("SELECT * FROM videos WHERE provider = 'instagram' ORDER BY id DESC LIMIT 1").get() as Record<string, unknown> | undefined;
  db.close();
  expect(row).toBeTruthy();
  const mediaPath = path.join(path.dirname(DB_PATH), 'media', String(row?.media_path));
  expect(path.resolve(mediaPath).startsWith(path.resolve(path.dirname(DB_PATH), 'media'))).toBe(true);
  expect(Number(row?.media_bytes)).toBeGreaterThan(100_000);

  const igContext = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 900 } });
  const igPage = await igContext.newPage();
  const igRequests = collectRequests(igPage);
  const igErrors = collectConsoleErrors(igPage);
  await igPage.goto(ticketUrl);
  await expect(igPage.getByRole('heading', { name: ticketTitle })).toBeVisible();
  await expect(igPage.locator('.comments-box')).toHaveCount(0);
  await expect(igPage.getByRole('button', { name: 'Play video' })).toBeVisible();

  const sessionKey = (await igPage.evaluate(() => window.sessionStorage.getItem('reelgate:sessionKey'))) ?? '';
  expect(sessionKey.length).toBeGreaterThan(20);
  const mediaChecks = await igPage.evaluate(async (key) => {
    const manifest = await fetch(`/media/${encodeURIComponent(key)}/manifest.mpd?mode=mp4`);
    const range = await fetch(`/media/${encodeURIComponent(key)}/progressive.mp4`, {
      headers: { Range: 'bytes=0-1023' },
    });
    const full = await fetch(`/media/${encodeURIComponent(key)}/progressive.mp4`, {
      headers: { Range: 'bytes=1024-2047' },
    });
    return {
      manifestStatus: manifest.status,
      rangeStatus: range.status,
      rangeHeader: range.headers.get('content-range'),
      rangeLength: (await range.arrayBuffer()).byteLength,
      fullStatus: full.status,
      fullHeader: full.headers.get('content-range'),
    };
  }, sessionKey);
  expect(mediaChecks.manifestStatus).toBe(404);
  expect(mediaChecks.rangeStatus).toBe(206);
  expect(mediaChecks.rangeHeader).toMatch(/^bytes 0-1023\/\d+$/);
  expect(mediaChecks.rangeLength).toBe(1024);
  expect(mediaChecks.fullStatus).toBe(206);
  expect(mediaChecks.fullHeader).toMatch(/^bytes 1024-2047\/\d+$/);

  await igPage.getByRole('button', { name: 'Play video' }).click();
  await expect.poll(async () => (await getVideoState(igPage))?.currentTime ?? 0, {
    timeout: 45_000,
    intervals: [500],
  }).toBeGreaterThan(1);
  const playState = await getVideoState(igPage);
  expect(playState?.error).toBeNull();
  assertOnlySameOrigin(igRequests);
  expect(igErrors.filter((message) => /Content Security Policy|pageerror/i.test(message))).toEqual([]);

  await page.bringToFront();
  await card.getByRole('button', { name: 'Remove video' }).click();
  await expect(card).toHaveCount(0, { timeout: 20_000 });
  expect(fs.existsSync(mediaPath)).toBe(false);
  await igPage.bringToFront();
  await expect(igPage.getByRole('heading', { name: "This link isn't active." })).toBeVisible({ timeout: 25_000 });
  await igContext.close();
});

test('public Facebook reel approval stores media, plays through an opaque file URL, and remove video deletes it', async ({ browser }) => {
  const { page } = parent;
  await page.goto('/parent');
  await expect(page.getByRole('heading', { name: 'Approve a video. Share a private link.' })).toBeVisible();
  const form = page.locator('form.approve-panel');
  await ensureMoreSettingsOpen(form);
  await form.getByLabel('Video link').fill('https://www.facebook.com/reel/1137987439273975');
  await expect(form.getByText(/Public Facebook videos are saved/)).toBeVisible();
  await expect(form.getByRole('checkbox', { name: /High quality/ })).toBeDisabled();
  await expect(form.getByRole('checkbox', { name: /Show comments/ })).toBeDisabled();
  await form.getByRole('button', { name: 'Approve and create link' }).click();

  await expect(page.locator('.ticket')).toBeVisible({ timeout: 90_000 });
  const ticketUrl = await page.locator('.ticket-link').inputValue();
  expect(ticketUrl).toMatch(/\/w\/#[A-Za-z0-9_-]{40,}$/);
  const ticketTitle = (await page.locator('.ticket h2').textContent())?.trim() ?? '';
  expect(ticketTitle.length).toBeGreaterThan(3);

  const card = page.locator('.video-card').filter({ hasText: 'Facebook' }).first();
  await expect(card).toBeVisible();
  await expect(card.getByRole('link', { name: ticketTitle })).toHaveAttribute('href', ticketUrl);
  await expect(card.getByText('Comments off')).toBeVisible();
  await expect(card.getByText(/Stored \d/)).toBeVisible();

  const db = new DatabaseSync(DB_PATH);
  const row = db.prepare("SELECT * FROM videos WHERE provider = 'facebook' ORDER BY id DESC LIMIT 1").get() as Record<string, unknown> | undefined;
  db.close();
  expect(row).toBeTruthy();
  expect(row?.source_id).toBe('1137987439273975');
  expect(String(row?.media_path)).toMatch(/^facebook\//);
  const mediaPath = path.join(path.dirname(DB_PATH), 'media', String(row?.media_path));
  expect(path.resolve(mediaPath).startsWith(path.resolve(path.dirname(DB_PATH), 'media'))).toBe(true);
  expect(Number(row?.media_bytes)).toBeGreaterThan(100_000);

  const fbContext = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 900 } });
  const fbPage = await fbContext.newPage();
  const fbRequests = collectRequests(fbPage);
  const fbErrors = collectConsoleErrors(fbPage);
  await fbPage.goto(ticketUrl);
  await expect(fbPage.getByRole('heading', { name: ticketTitle })).toBeVisible();
  await expect(fbPage.locator('.comments-box')).toHaveCount(0);
  await expect(fbPage.getByRole('button', { name: 'Play video' })).toBeVisible();

  const sessionKey = (await fbPage.evaluate(() => window.sessionStorage.getItem('reelgate:sessionKey'))) ?? '';
  expect(sessionKey.length).toBeGreaterThan(20);
  const mediaChecks = await fbPage.evaluate(async (key) => {
    const manifest = await fetch(`/media/${encodeURIComponent(key)}/manifest.mpd?mode=mp4`);
    const range = await fetch(`/media/${encodeURIComponent(key)}/progressive.mp4`, {
      headers: { Range: 'bytes=0-1023' },
    });
    const full = await fetch(`/media/${encodeURIComponent(key)}/progressive.mp4`, {
      headers: { Range: 'bytes=1024-2047' },
    });
    return {
      manifestStatus: manifest.status,
      rangeStatus: range.status,
      rangeHeader: range.headers.get('content-range'),
      rangeLength: (await range.arrayBuffer()).byteLength,
      fullStatus: full.status,
      fullHeader: full.headers.get('content-range'),
    };
  }, sessionKey);
  expect(mediaChecks.manifestStatus).toBe(404);
  expect(mediaChecks.rangeStatus).toBe(206);
  expect(mediaChecks.rangeHeader).toMatch(/^bytes 0-1023\/\d+$/);
  expect(mediaChecks.rangeLength).toBe(1024);
  expect(mediaChecks.fullStatus).toBe(206);
  expect(mediaChecks.fullHeader).toMatch(/^bytes 1024-2047\/\d+$/);

  await fbPage.getByRole('button', { name: 'Play video' }).click();
  await expect.poll(async () => (await getVideoState(fbPage))?.currentTime ?? 0, {
    timeout: 45_000,
    intervals: [500],
  }).toBeGreaterThan(1);
  const playState = await getVideoState(fbPage);
  expect(playState?.error).toBeNull();
  assertOnlySameOrigin(fbRequests);
  expect(fbErrors.filter((message) => /Content Security Policy|pageerror/i.test(message))).toEqual([]);

  await page.bringToFront();
  await card.getByRole('button', { name: 'Remove video' }).click();
  await expect(card).toHaveCount(0, { timeout: 20_000 });
  expect(fs.existsSync(mediaPath)).toBe(false);
  await fbPage.bringToFront();
  await expect(fbPage.getByRole('heading', { name: "This link isn't active." })).toBeVisible({ timeout: 25_000 });
  await fbContext.close();
});
