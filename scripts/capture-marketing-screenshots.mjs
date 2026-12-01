/**
 * Recapture public marketing screenshot light/dark pairs from a seeded demo.
 *
 * Prerequisites: exported root `.env`, `bun run db:migrate`, `bun run demo:seed`
 * (or `dev:seed`), and the web app on CAPTURE_BASE_URL (default localhost:3000).
 * Signs in as owner@timeline.dev (and onboarding@timeline.dev for first-run
 * shots). Writes 2880×1800 desktop and 780×1688 mobile RGB PNGs to
 * CAPTURE_OUT_DIR (default /tmp/marketing-screenshots).
 *
 * Inventory stems (committed marketing files) are always captured. Extra
 * artifact stems (sign-in, onboarding, settings, billing, …) are captured
 * unless CAPTURE_INVENTORY_ONLY=1.
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { chromium } from '@playwright/test';

const BASE_URL = process.env.CAPTURE_BASE_URL ?? 'http://localhost:3000';
const OUT_DIR = process.env.CAPTURE_OUT_DIR ?? '/tmp/marketing-screenshots';
const OWNER_EMAIL = 'owner@timeline.dev';
const ONBOARDING_EMAIL = 'onboarding@timeline.dev';
const PASSWORD = 'timeline-dev';
const EMPTY_TEAM_ID = '20000000-0000-4000-8000-000000000010';
const CAPTURE_INVENTORY_ONLY = process.env.CAPTURE_INVENTORY_ONLY === '1';
const SKIP_EXISTING = process.env.CAPTURE_SKIP_EXISTING === '1';
const DARK_LUMINANCE_CEILING = Number(process.env.CAPTURE_DARK_LUMINANCE_MAX ?? '70');

const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 2 };
const MOBILE = { width: 390, height: 844, deviceScaleFactor: 2 };

/**
 * @typedef {{
 *   stem: string,
 *   path: string,
 *   wait: string | RegExp,
 *   prepare?: (page: import('@playwright/test').Page) => Promise<void>,
 *   afterStabilize?: (page: import('@playwright/test').Page) => Promise<void>,
 *   mobile?: boolean,
 *   auth?: 'none' | 'owner' | 'onboarding',
 *   optional?: boolean,
 * }} Shot
 */

/** @type {Shot[]} */
const DESKTOP_SHOTS = [
  {
    stem: '11-timeline',
    path: '/app/timeline',
    wait: '[data-moment-id]',
  },
  {
    stem: '12-timeline-slack',
    path: '/app/timeline?source=slack&mode=events',
    wait: /Slack|#product|#eng|#hiring/i,
  },
  {
    stem: '14-timeline-email',
    path: '/app/timeline?source=email&mode=events&event=92000000-0000-4000-8000-000000000003',
    // Desktop inspector uses compact "Activity" (not "Source evidence"). Avoid the
    // hidden floating-agent title that also contains "Northwind Capital".
    wait: /Activity|Original email|Priya Shah/,
  },
  {
    stem: '15-timeline-meeting',
    path: '/app/timeline?source=meeting&mode=events',
    wait: /Open transcript|Daily product standup|Meeting/,
  },
  {
    stem: '17-timeline-voice',
    path: '/app/timeline?source=telegram&mode=events&event=92000000-0000-4000-8000-000000000fa1',
    wait: /Voice memo|Activity|Original telegram|0:00/,
  },
  {
    stem: '18-sources',
    path: '/app/connections/sources',
    wait: /Connected providers|Telegram|Google Drive|Notion|HubSpot|Granola/,
  },
  {
    stem: '19-agent-tools',
    path: '/app/connections/agent-tools',
    wait: /Agent access|Timeline MCP/,
  },
  {
    stem: '22-client-northstar',
    path: '/app/objects/a4000000-0000-4000-8000-000000000001',
    wait: /Northstar Works/,
  },
  {
    stem: '23-project-northstar',
    path: '/app/objects/a3000000-0000-4000-8000-000000000001',
    wait: /Northstar pilot/,
  },
  {
    stem: '24-task-northstar',
    path: '/app/objects/a3000000-0000-4000-8000-000000000002',
    wait: /Validate Northstar pilot export/,
  },
  {
    stem: '25-tasks',
    path: '/app/tasks?view=list',
    wait: /Open \d+|In progress|Tasks/,
  },
  {
    stem: '27-board-dealflow',
    path: '/app/boards/b1000000-0000-4000-8000-000000000001',
    wait: /Customer dealflow|Helio Retail|Northstar Works/,
  },
  {
    stem: '29-approvals',
    path: '/app/approvals?status=pending',
    wait: /To review|Pending \d+|Why this was suggested/,
  },
  {
    stem: '31-ask-status',
    path: '/app/chat?session=ab000000-0000-4000-8000-000000000002',
    wait: /Northstar status|current status of the Northstar/,
  },
  {
    stem: '32-ask-handoff',
    path: '/app/chat?session=ab000000-0000-4000-8000-000000000009',
    wait: /Northstar handoff brief|handoff brief for the incoming owner/,
    prepare: filterHandoffSidebar,
    afterStabilize: hoverHandoffCitation,
  },
  {
    stem: '33-digest',
    path: '/app/digests?digest=ac000000-0000-4000-8000-000000000014',
    wait: /Highlights|Follow-ups/,
    prepare: resetDigestScroll,
  },
  {
    stem: '35b-meeting-northstar',
    path: '/app/meetings/55000000-0000-4000-8000-000000000001',
    wait: /Northstar pilot handoff review|Transcript/,
  },
  {
    stem: '44-work',
    path: '/app/work',
    // Work hub now shows a prioritized queue (not pinned dealflow cards).
    // Avoid the mobile-only "Pinned work" jump link (xl:hidden).
    wait: /Work queue|Prioritized work|Validate Northstar pilot export/,
  },
];

/** @type {Shot[]} */
const MOBILE_SHOTS = [
  {
    stem: '53-timeline-mobile',
    path: '/app/timeline',
    wait: '[data-moment-id]',
    mobile: true,
  },
  {
    stem: '54-ask-recap-mobile',
    path: '/app/chat?session=ab000000-0000-4000-8000-000000000001',
    wait: /What did the team achieve recently\?|Recent activity recap/,
    mobile: true,
  },
  {
    stem: '55-sources-mobile',
    path: '/app/connections/sources',
    wait: /Connected providers|Telegram|Google Drive|Notion|HubSpot|Granola/,
    mobile: true,
  },
  {
    stem: '56-project-northstar-mobile',
    path: '/app/objects/a3000000-0000-4000-8000-000000000001',
    wait: /Northstar pilot/,
    mobile: true,
  },
  {
    stem: '57-approvals-mobile',
    path: '/app/approvals?status=pending',
    wait: /To review|Pending \d+|Why this was suggested|Create Kite reopen follow-up/,
    mobile: true,
  },
];

/** Extra stems for the full artifact zip; not copied into the repo inventory. */
/** @type {Shot[]} */
const ARTIFACT_DESKTOP_SHOTS = [
  {
    stem: '01-sign-in',
    path: '/sign-in',
    wait: /Welcome back|Sign in to your team/,
    auth: 'none',
  },
  {
    stem: '02-sign-up',
    path: '/sign-up',
    wait: /Create your account|Start free|Selected plan/,
    auth: 'none',
  },
  {
    stem: '03-sign-up-team',
    path: '/sign-up?plan=team',
    wait: /Selected plan|Team is|Create your account/,
    auth: 'none',
  },
  {
    stem: '04-pricing',
    path: '/pricing',
    wait: /Start free|Choose how you pay|Team/,
    auth: 'none',
  },
  {
    stem: '05-onboarding-welcome',
    path: '/onboarding',
    wait: /Your team is ready|Name your team|How does your team mostly work/,
    auth: 'onboarding',
  },
  {
    stem: '05-onboarding-chooser',
    path: '/onboarding',
    wait: /Your team is ready|Start with one source|Name your team/,
    auth: 'onboarding',
    prepare: continueOnboardingToChooser,
  },
  {
    stem: '18-granola-setup',
    path: '/app/connections/sources#granola',
    wait: /Granola/,
    prepare: waitForProviderSheet('Granola'),
  },
  {
    stem: '18-hubspot-setup',
    path: '/app/connections/sources#hubspot',
    wait: /HubSpot/,
    prepare: waitForProviderSheet('HubSpot'),
  },
  {
    stem: '18-notion-setup',
    path: '/app/connections/sources#notion',
    wait: /Notion/,
    prepare: waitForProviderSheet('Notion'),
  },
  {
    stem: '20-integration-history',
    path: '/app/team/integrations/audit',
    wait: /Integration audit|activity|sync history|No activity/,
  },
  {
    stem: '21-clients',
    path: '/app/objects?type=company',
    wait: /Companies|Northstar Works|Objects/,
  },
  {
    stem: '26-projects',
    path: '/app/objects?type=project',
    wait: /Projects|Northstar pilot/,
  },
  {
    stem: '28-boards',
    path: '/app/boards',
    wait: /Boards|Customer dealflow/,
  },
  {
    stem: '28-board-import-github',
    path: '/app/connections/import?provider=github',
    wait: /Import and keep in sync|GitHub/,
    optional: true,
  },
  {
    stem: '28-board-import-linear',
    path: '/app/connections/import?provider=linear',
    wait: /Import and keep in sync|Linear/,
    optional: true,
  },
  {
    stem: '28-board-import-hubspot',
    path: '/app/connections/import?provider=hubspot',
    wait: /Import and keep in sync|HubSpot/,
    optional: true,
  },
  {
    stem: '34-meetings',
    path: '/app/meetings',
    wait: /Meetings|Northstar|Granola|Transcript/,
  },
  {
    stem: '36-updates',
    path: '/app/updates',
    wait: /Your schedules|Updates|Daily/,
  },
  {
    stem: '37-team-settings',
    path: '/app/team',
    wait: /Team settings|General|Members/,
  },
  {
    stem: '38-guest-sharing',
    path: '/app/team/guests',
    wait: /Guest access|Share individual notes/,
  },
  {
    stem: '39-billing',
    path: '/app/team?section=billing',
    wait: /Billing|Free|Team|Included usage/,
  },
  {
    stem: '40-usage',
    path: '/app/usage',
    wait: /Usage|workspace usage|Included/,
  },
];

/** @type {Shot[]} */
const ARTIFACT_MOBILE_SHOTS = [
  {
    stem: '01-sign-in-mobile',
    path: '/sign-in',
    wait: /Welcome back|Sign in to your team/,
    auth: 'none',
    mobile: true,
  },
  {
    stem: '02-sign-up-mobile',
    path: '/sign-up',
    wait: /Create your account|Start free|Selected plan/,
    auth: 'none',
    mobile: true,
  },
  {
    stem: '03-sign-up-team-mobile',
    path: '/sign-up?plan=team',
    wait: /Selected plan|Team is|Create your account/,
    auth: 'none',
    mobile: true,
  },
  {
    stem: '04-pricing-mobile',
    path: '/pricing',
    wait: /Start free|Choose how you pay|Team/,
    auth: 'none',
    mobile: true,
  },
  {
    stem: '05-onboarding-chooser-mobile',
    path: '/onboarding',
    wait: /Your team is ready|Start with one source|Name your team/,
    auth: 'onboarding',
    mobile: true,
    optional: true,
    prepare: continueOnboardingToChooser,
  },
  {
    stem: '21-clients-mobile',
    path: '/app/objects?type=company',
    wait: /Companies|Northstar Works|Objects/,
    mobile: true,
  },
  {
    stem: '26-projects-mobile',
    path: '/app/objects?type=project',
    wait: /Projects|Northstar pilot/,
    mobile: true,
  },
  {
    stem: '28-boards-mobile',
    path: '/app/boards',
    wait: /Boards|Customer dealflow/,
    mobile: true,
  },
  {
    stem: '34-meetings-mobile',
    path: '/app/meetings',
    wait: /Meetings|Northstar|Granola/,
    mobile: true,
  },
  {
    stem: '36-updates-mobile',
    path: '/app/updates',
    wait: /Your schedules|Updates|Daily/,
    mobile: true,
  },
  {
    stem: '37-team-settings-mobile',
    path: '/app/team',
    wait: /Team settings|General|Members/,
    mobile: true,
  },
  {
    stem: '39-billing-mobile',
    path: '/app/team?section=billing',
    wait: /Billing|Free|Team|Included usage/,
    mobile: true,
  },
];

const INVENTORY_UNTHMED_MOBILE = [
  '53-timeline-mobile',
  '54-ask-recap-mobile',
  '55-sources-mobile',
  '56-project-northstar-mobile',
  '57-approvals-mobile',
];

const STEM_FILTER = new Set(
  (process.env.CAPTURE_STEMS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
);

function selectShots(shots) {
  if (STEM_FILTER.size === 0) return shots;
  return shots.filter((shot) => STEM_FILTER.has(shot.stem));
}

function allDesktopShots() {
  return [
    ...DESKTOP_SHOTS.map((shot) => ({ ...shot, auth: shot.auth ?? 'owner' })),
    ...(CAPTURE_INVENTORY_ONLY
      ? []
      : ARTIFACT_DESKTOP_SHOTS.map((shot) => ({ ...shot, auth: shot.auth ?? 'owner' }))),
  ];
}

function allMobileShots() {
  return [
    ...MOBILE_SHOTS.map((shot) => ({ ...shot, auth: shot.auth ?? 'owner', mobile: true })),
    ...(CAPTURE_INVENTORY_ONLY
      ? []
      : ARTIFACT_MOBILE_SHOTS.map((shot) => ({
          ...shot,
          auth: shot.auth ?? 'owner',
          mobile: true,
        }))),
  ];
}

async function filterHandoffSidebar(page) {
  const search = page.getByRole('searchbox', { name: 'Search chats' });
  await search.waitFor({ state: 'visible', timeout: 15_000 });
  await search.fill('handoff');
  await page.getByText('Northstar handoff brief', { exact: false }).first().waitFor({
    timeout: 10_000,
  });
  // Recap should drop out of the filtered sidebar.
  await page.waitForTimeout(300);
}

async function hoverHandoffCitation(page) {
  // After stabilize() the pointer is at 0,0. Headless Chromium often reports
  // `(hover: none)`, so mouseenter never opens the citation popover. Focus does
  // (onFocus -> openCard) without a click that would toggle Radix closed.
  const marker = page.getByRole('button', { name: /^Citation 2\b/i }).first();
  await marker.waitFor({ state: 'visible', timeout: 15_000 });
  await marker.scrollIntoViewIfNeeded();
  await marker.focus();
  const dialog = page.getByRole('dialog').filter({
    hasText: /citation|field-mapping|Open on Timeline|Email/i,
  });
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForFunction(
    () => {
      const nodes = [...document.querySelectorAll('[role="dialog"]')];
      const text = nodes.map((node) => node.textContent ?? '').join('\n');
      return (
        /Open on Timeline|field-mapping/i.test(text) &&
        !text.includes('Loading citation') &&
        !text.includes('Open this citation to load')
      );
    },
    undefined,
    { timeout: 45_000 },
  );
  await page.waitForTimeout(250);
}

async function resetDigestScroll(page) {
  // `?digest=` scrolls the inner overflow pane, not the window.
  for (let i = 0; i < 8; i += 1) {
    await page.evaluate(() => {
      document.querySelectorAll('.overflow-y-auto, .overflow-x-hidden').forEach((el) => {
        el.scrollTop = 0;
      });
      window.scrollTo(0, 0);
      document.querySelector('nextjs-portal')?.remove();
    });
    if (await page.getByRole('heading', { name: /Digests/i }).isVisible()) {
      break;
    }
    await page.waitForTimeout(150);
  }
}

function waitForProviderSheet(name) {
  return async (page) => {
    const title = page.getByRole('heading', { name, exact: true }).first();
    await title.waitFor({ state: 'visible', timeout: 15_000 });
  };
}

async function continueOnboardingToChooser(page) {
  const chooser = page.getByRole('heading', { name: /Start with one source/i });
  if (await chooser.isVisible().catch(() => false)) return;
  const continueButton = page.getByRole('button', { name: /^Continue$/i }).first();
  if ((await continueButton.count()) > 0) {
    await continueButton.scrollIntoViewIfNeeded().catch(() => {});
    await continueButton.click({ force: true, timeout: 8_000 }).catch(() => {});
  }
  await chooser.waitFor({ state: 'visible', timeout: 30_000 });
}

async function resetEmptyOnboardingPhase() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.warn('skip onboarding reset: DATABASE_URL unset');
    return;
  }
  try {
    const sql = new Bun.SQL(databaseUrl);
    try {
      await sql`
        UPDATE team_first_run
        SET phase = 'welcome',
            starter_path = NULL,
            starter_selected_at = NULL,
            updated_at = NOW()
        WHERE team_id = ${EMPTY_TEAM_ID}
      `;
    } finally {
      await sql.close();
    }
  } catch (error) {
    console.warn('onboarding reset failed:', error);
  }
}

async function signIn(page, email) {
  await page.goto(`${BASE_URL}/sign-in`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(app|onboarding)(\/|$)/, {
    timeout: 60_000,
    waitUntil: 'domcontentloaded',
  });
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function dismissConsentPopups(page) {
  // Public analytics consent only. Never match bare Reject/Close/Dismiss in /app —
  // Approvals' Reject mutates the seed and leaves toasts in the shot.
  const consentButtons = [
    page.getByRole('dialog').getByRole('button', { name: /^Reject analytics$/i }),
    page.locator('[data-analytics-choice-banner]').getByRole('button', { name: /^Reject$/i }),
  ];
  for (const button of consentButtons) {
    const target = button.first();
    if ((await target.count()) === 0) continue;
    if (!(await target.isVisible().catch(() => false))) continue;
    await target.click({ timeout: 2_000 }).catch(() => {});
    await page.waitForTimeout(150);
  }
  await page.evaluate(() => {
    document.querySelector('nextjs-portal')?.remove();
    // Clear any leftover Sonner toasts so product shots stay clean.
    document.querySelectorAll('[data-sonner-toaster], [data-sonner-toast]').forEach((node) => {
      node.remove();
    });
  });
}

async function stabilize(page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await dismissConsentPopups(page);
  await page.addStyleTag({
    content:
      '*,*::before,*::after{animation-duration:0s!important;transition-duration:0s!important}',
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
    document.querySelector('nextjs-portal')?.remove();
  });
  await page.mouse.move(0, 0);
}

function meanLuminance(pngPath) {
  const python = `
from pathlib import Path
import struct, zlib, sys
path = Path(sys.argv[1])
data = path.read_bytes()
assert data[:8] == b"\\x89PNG\\r\\n\\x1a\\n"
offset = 8
width = height = None
idat = b""
while offset < len(data):
    length = struct.unpack(">I", data[offset:offset+4])[0]
    ctype = data[offset+4:offset+8]
    chunk = data[offset+8:offset+8+length]
    offset += 12 + length
    if ctype == b"IHDR":
        width, height, bit, color = struct.unpack(">IIBB", chunk[:10])
    elif ctype == b"IDAT":
        idat += chunk
    elif ctype == b"IEND":
        break
raw = zlib.decompress(idat)
if color != 2 and color != 6:
    print("skip")
    raise SystemExit(0)
bpp = 3 if color == 2 else 4
stride = width * bpp
rows = []
i = 0
prev = bytearray(stride)
out = bytearray()
for y in range(height):
    filter_type = raw[i]
    i += 1
    scan = bytearray(raw[i:i+stride])
    i += stride
    if filter_type == 1:
        for x in range(stride):
            left = scan[x-bpp] if x >= bpp else 0
            scan[x] = (scan[x] + left) & 255
    elif filter_type == 2:
        for x in range(stride):
            scan[x] = (scan[x] + prev[x]) & 255
    elif filter_type == 3:
        for x in range(stride):
            left = scan[x-bpp] if x >= bpp else 0
            scan[x] = (scan[x] + ((left + prev[x]) // 2)) & 255
    elif filter_type == 4:
        def paeth(a,b,c):
            p = a + b - c
            pa, pb, pc = abs(p-a), abs(p-b), abs(p-c)
            if pa <= pb and pa <= pc: return a
            if pb <= pc: return b
            return c
        for x in range(stride):
            left = scan[x-bpp] if x >= bpp else 0
            up = prev[x]
            ul = prev[x-bpp] if x >= bpp else 0
            scan[x] = (scan[x] + paeth(left, up, ul)) & 255
    elif filter_type != 0:
        print("skip")
        raise SystemExit(0)
    prev = scan
    out.extend(scan)
total = 0.0
pixels = width * height
step = bpp
for i in range(0, len(out), step):
    r, g, b = out[i], out[i+1], out[i+2]
    total += 0.2126*r + 0.7152*g + 0.0722*b
print(f"{total/pixels:.2f}")
`;
  const result = spawnSync('python3', ['-c', python, pngPath], { encoding: 'utf8' });
  const value = (result.stdout ?? '').trim();
  if (result.status !== 0 || !value || value === 'skip') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function gotoWithRetry(page, path) {
  const url = `${BASE_URL}${path}`;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180_000 });
      return;
    } catch (error) {
      lastError = error;
      const message = String(error);
      const retryable =
        message.includes('ERR_CONNECTION_REFUSED') ||
        message.includes('Timeout') ||
        message.includes('net::ERR_');
      if (!retryable || attempt === 3) throw error;
      console.warn(`retry ${attempt}/3 goto ${path}: ${message.split('\n')[0]}`);
      await page.waitForTimeout(8_000);
    }
  }
  throw lastError;
}

function darkLuminanceOk(pngPath) {
  const luminance = meanLuminance(pngPath);
  if (luminance != null && luminance > DARK_LUMINANCE_CEILING) return { ok: false, luminance };
  return { ok: true, luminance };
}

async function captureShot(page, shot, theme) {
  const dest = join(OUT_DIR, `${shot.stem}-${theme}.png`);
  if (SKIP_EXISTING && existsSync(dest)) {
    if (theme === 'dark') {
      const existing = darkLuminanceOk(dest);
      if (!existing.ok) {
        unlinkSync(dest);
        console.warn(
          `re-capture ${shot.stem}-dark.png: existing mean luminance ${existing.luminance.toFixed(1)} exceeds ${DARK_LUMINANCE_CEILING}`,
        );
      } else {
        console.log(`skip existing ${shot.stem}-${theme}.png`);
        return;
      }
    } else {
      console.log(`skip existing ${shot.stem}-${theme}.png`);
      return;
    }
  }
  await gotoWithRetry(page, shot.path);
  await page.waitForLoadState('networkidle').catch(() => {});
  // Regex waits scoped to main content: collapsed nav labels (e.g. "Meetings")
  // are aria-hidden on mobile and would otherwise steal getByText().first().
  const waiter =
    typeof shot.wait === 'string'
      ? page.locator(shot.wait).first()
      : page.locator('main, [role="main"]').getByText(shot.wait).filter({ visible: true }).first();
  await waiter.waitFor({ timeout: 45_000 });
  if (shot.prepare) await shot.prepare(page);
  await stabilize(page);
  if (shot.afterStabilize) await shot.afterStabilize(page);
  await page.waitForTimeout(400);
  const htmlClass = await page.locator('html').getAttribute('class');
  const isDark = (htmlClass ?? '').split(/\s+/).includes('dark');
  if (theme === 'dark' && !isDark) {
    throw new Error(`${shot.stem}: expected dark class, got ${htmlClass}`);
  }
  if (theme === 'light' && isDark) {
    throw new Error(`${shot.stem}: expected light html, got ${htmlClass}`);
  }
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp.png`;
  try {
    await page.screenshot({
      path: tmp,
      fullPage: false,
      animations: 'disabled',
      type: 'png',
    });
    if (theme === 'dark') {
      const checked = darkLuminanceOk(tmp);
      if (!checked.ok) {
        throw new Error(
          `${shot.stem}-dark mean luminance ${checked.luminance.toFixed(1)} exceeds ${DARK_LUMINANCE_CEILING}`,
        );
      }
      console.log(
        `captured ${shot.stem}-${theme}.png html=${htmlClass} luminance=${checked.luminance ?? 'n/a'}`,
      );
    } else {
      console.log(`captured ${shot.stem}-${theme}.png html=${htmlClass}`);
    }
    renameSync(tmp, dest);
  } catch (error) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw error;
  }
}

async function runTheme(browser, theme, shots, viewport, auth) {
  const context = await browser.newContext({
    colorScheme: theme,
    reducedMotion: 'reduce',
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    baseURL: BASE_URL,
  });
  await context.addInitScript((value) => {
    window.localStorage.setItem('tl-theme', value);
    // Cookie shape: version|choice|timestampMs (see public-analytics-consent.ts).
    const consent = `2|rejected|${Date.now()}`;
    document.cookie = `tl_analytics_consent=${consent}; path=/; max-age=15552000; SameSite=Lax`;
  }, theme);
  const page = await context.newPage();
  try {
    if (auth === 'onboarding') await resetEmptyOnboardingPhase();
    if (auth === 'owner') await signIn(page, OWNER_EMAIL);
    if (auth === 'onboarding') await signIn(page, ONBOARDING_EMAIL);
    for (const shot of shots) {
      try {
        await captureShot(page, shot, theme);
      } catch (error) {
        const dest = join(OUT_DIR, `${shot.stem}-${theme}.FAILED.png`);
        await page.screenshot({ path: dest, fullPage: true }).catch(() => {});
        if (shot.optional) {
          console.warn(`SKIPPED optional ${shot.stem}-${theme}:`, error);
          continue;
        }
        console.error(`FAILED ${shot.stem}-${theme}:`, error);
        throw error;
      }
    }
  } finally {
    if (auth === 'onboarding') await resetEmptyOnboardingPhase();
    await context.close();
  }
}

async function runShotGroups(browser, shots, viewport, label) {
  const groups = new Map();
  for (const shot of shots) {
    const key = shot.auth ?? 'owner';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(shot);
  }
  for (const theme of ['dark', 'light']) {
    for (const auth of ['none', 'owner', 'onboarding']) {
      const group = groups.get(auth);
      if (!group?.length) continue;
      console.log(`--- ${label} ${theme} auth=${auth} shots=${group.length}`);
      await runTheme(browser, theme, group, viewport, auth);
    }
  }
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const desktopShots = selectShots(allDesktopShots());
  const mobileShots = selectShots(allMobileShots());
  console.log(
    `capture desktop=${desktopShots.length} mobile=${mobileShots.length} inventoryOnly=${CAPTURE_INVENTORY_ONLY}`,
  );
  if (STEM_FILTER.size > 0) {
    console.log(`CAPTURE_STEMS filter: ${[...STEM_FILTER].join(', ')}`);
  }
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    if (desktopShots.length > 0) {
      await runShotGroups(browser, desktopShots, DESKTOP, 'desktop');
    }
    if (mobileShots.length > 0) {
      await runShotGroups(browser, mobileShots, MOBILE, 'mobile');
    }
  } finally {
    await browser.close();
  }

  // Keep unthemed mobile files in sync with the dark recapture.
  for (const stem of INVENTORY_UNTHMED_MOBILE) {
    const dark = join(OUT_DIR, `${stem}-dark.png`);
    const unthemed = join(OUT_DIR, `${stem}.png`);
    if (!existsSync(dark) || !darkLuminanceOk(dark).ok) continue;
    copyFileSync(dark, unthemed);
  }
  console.log('done', OUT_DIR);
}

await main();
