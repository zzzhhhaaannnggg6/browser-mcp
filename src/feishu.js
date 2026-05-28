import { chromium } from 'playwright';
import TurndownService from 'turndown';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const AUTH_DIR = path.join(DATA_DIR, 'auth');
const TENANT_FILE = path.join(DATA_DIR, 'tenant.json');

// Auxiliary feishu/lark subdomains that aren't the user's actual tenant
const AUX_HOSTS = new Set([
  'accounts',
  'passport',
  'www',
  'open',
  'oapi',
  'sso',
  'cas',
  'sf3-cn',
  'sf-jx-cn',
  'lf3-cn',
  'sf1-feishu',
  'auth',
  'login',
]);

function isAuxHost(host) {
  const first = host.split('.')[0];
  return AUX_HOSTS.has(first) || first.startsWith('sf') || first.startsWith('lf');
}

function readTenantCache() {
  try {
    return JSON.parse(fs.readFileSync(TENANT_FILE, 'utf-8'));
  } catch {
    return null;
  }
}

function writeTenantCache(origin) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(TENANT_FILE, JSON.stringify({ origin }, null, 2));
}

export function setTenant(origin) {
  if (!/^https?:\/\//.test(origin)) origin = 'https://' + origin;
  const u = new URL(origin);
  writeTenantCache(`${u.protocol}//${u.host}`);
  return `${u.protocol}//${u.host}`;
}

const REAL_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_DOMAIN = process.env.FEISHU_DOMAIN || 'feishu.cn';

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
});

export async function openContext({ headless = true } = {}) {
  const context = await chromium.launchPersistentContext(AUTH_DIR, {
    channel: 'chrome',
    headless,
    userAgent: REAL_UA,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  return context;
}

export async function getOrigin(context) {
  // 1. cached?
  const cached = readTenantCache();
  if (cached?.origin) return cached.origin;

  // 2. infer from cookies (skip aux hosts)
  const cookies = await context.cookies();
  const hosts = new Set();
  for (const c of cookies) {
    if (c.domain.includes('feishu.cn') || c.domain.includes('larksuite.com')) {
      hosts.add(c.domain.replace(/^\./, ''));
    }
  }
  for (const h of hosts) {
    if (h.split('.').length >= 3 && !isAuxHost(h)) {
      const origin = `https://${h}`;
      writeTenantCache(origin);
      return origin;
    }
  }

  // 3. discover by navigating to known logged-in landing
  const page = await context.newPage();
  try {
    await page.goto(`https://www.${DEFAULT_DOMAIN}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    const u = new URL(page.url());
    if (!isAuxHost(u.host) && (u.host.endsWith('feishu.cn') || u.host.endsWith('larksuite.com'))) {
      const origin = `${u.protocol}//${u.host}`;
      writeTenantCache(origin);
      return origin;
    }
  } finally {
    await page.close();
  }

  return `https://www.${DEFAULT_DOMAIN}`;
}

export async function debugCookies(context) {
  const cookies = await context.cookies();
  const hosts = {};
  for (const c of cookies) {
    const h = c.domain.replace(/^\./, '');
    hosts[h] = (hosts[h] || 0) + 1;
  }
  return { totalCookies: cookies.length, hosts };
}

export async function checkSession(context) {
  const page = await context.newPage();
  try {
    const origin = await getOrigin(context);
    const resp = await page.goto(`${origin}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });
    const finalUrl = page.url();
    const loggedIn =
      !finalUrl.includes('/login') &&
      !finalUrl.includes('/passport') &&
      !finalUrl.includes('sso');
    return { loggedIn, origin, finalUrl, status: resp?.status() ?? null };
  } finally {
    await page.close();
  }
}

export async function search(context, query, { limit = 20 } = {}) {
  const origin = await getOrigin(context);
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(1200);

    // Open search modal via the left-sidebar entry
    await page.click('.wiki-search-entry-item', { timeout: 10000 });
    await page.waitForTimeout(700);

    // The modal auto-focuses its input — type directly
    await page.keyboard.type(query, { delay: 25 });

    // Wait for result list to appear
    await page
      .waitForSelector(
        '.ws_ccm-search-list-result-list a, ._resultList_ndhhc_1 a',
        { timeout: 10000 }
      )
      .catch(() => {});
    await page.waitForTimeout(800);

    const items = await page.$$eval(
      '.ws_ccm-search-list-result-list a, ._resultList_ndhhc_1 a',
      (els, max) =>
        els.slice(0, max).map((a) => {
          const text = (a.innerText || '').trim();
          const lines = text
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          let titleIdx = 0;
          while (titleIdx < lines.length && lines[titleIdx].length <= 2) titleIdx++;
          const title = lines[titleIdx] || lines[0] || '';
          const snippet = lines
            .slice(titleIdx + 1)
            .join(' ')
            .slice(0, 400);
          return { title, url: a.href, snippet };
        }),
      limit
    );

    const seen = new Set();
    const uniq = [];
    for (const it of items) {
      if (!it.url || seen.has(it.url)) continue;
      // skip the "advanced search" link
      if (it.title.includes('在高级搜索中查看')) continue;
      seen.add(it.url);
      uniq.push({ ...it, type: detectType(it.url) });
    }

    return { query, origin, count: uniq.length, items: uniq };
  } finally {
    await page.close();
  }
}

export async function listWiki(context, url, { maxRounds = 25 } = {}) {
  const origin = new URL(url).origin;
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(2000);

    const recorded = new Map();
    const collect = async () => {
      const found = await page.$$eval('.workspace-tree-view-node', (els) =>
        els.map((el) => ({
          uid: el.getAttribute('data-node-uid') || '',
          level: parseInt(el.getAttribute('data-node-level') || '0', 10),
          pos: parseInt(el.getAttribute('data-node-pos') || '0', 10),
          title: (el.innerText || '').trim().split('\n')[0],
          hasArrow: !!el.querySelector('.workspace-tree-view-node-expand-arrow'),
        }))
      );
      for (const f of found) {
        if (!f.uid || recorded.has(f.uid)) continue;
        const params = new URLSearchParams(f.uid);
        const token = params.get('wikiToken');
        recorded.set(f.uid, {
          title: f.title,
          level: f.level,
          pos: f.pos,
          url: token ? `${origin}/wiki/${token}` : null,
          hasChildren: f.hasArrow,
        });
      }
      return found;
    };

    const clicked = new Set();
    for (let round = 0; round < maxRounds; round++) {
      await collect();

      // scroll the tree container to load virtualized rows
      await page
        .evaluate(() => {
          const c = document.querySelector('.wiki-tree-inner-container, .sidebar-styled__TreeContentWrapper-dWyGgW');
          if (c) c.scrollTop = c.scrollHeight;
        })
        .catch(() => {});
      await page.waitForTimeout(300);
      await collect();
      await page
        .evaluate(() => {
          const c = document.querySelector('.wiki-tree-inner-container, .sidebar-styled__TreeContentWrapper-dWyGgW');
          if (c) c.scrollTop = 0;
        })
        .catch(() => {});
      await page.waitForTimeout(200);

      // click one unclicked arrow per round (slow but stable)
      const handles = await page.$$('.workspace-tree-view-node');
      let didClick = false;
      for (const h of handles) {
        const uid = await h.getAttribute('data-node-uid');
        if (!uid || clicked.has(uid)) continue;
        clicked.add(uid);
        const arrow = await h.$('.workspace-tree-view-node-expand-arrow');
        if (!arrow) continue;
        try {
          await arrow.click({ timeout: 1500 });
          didClick = true;
          await page.waitForTimeout(250);
          break;
        } catch {}
      }
      if (!didClick) break;
    }
    await collect();

    const items = Array.from(recorded.values()).sort((a, b) => {
      if (a.level !== b.level) return a.level - b.level;
      return a.pos - b.pos;
    });

    return { space: url, origin, count: items.length, items };
  } finally {
    await page.close();
  }
}

function detectType(url) {
  if (url.includes('/docx/')) return 'docx';
  if (url.includes('/wiki/')) return 'wiki';
  if (url.includes('/docs/')) return 'docs';
  if (url.includes('/sheets/')) return 'sheet';
  if (url.includes('/base/')) return 'bitable';
  if (url.includes('/file/')) return 'file';
  return 'unknown';
}

export async function fetchDoc(context, url) {
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    const type = detectType(page.url());

    // Wait for document body to render
    const bodySelectors = [
      '.docx-render',
      '[class*="docx-page"]',
      '[class*="page-content"]',
      '.doc-render',
      'main',
    ];
    for (const sel of bodySelectors) {
      const el = await page.$(sel);
      if (el) break;
    }
    // Give React a beat to finish
    await page.waitForTimeout(1500);

    let title = await page
      .locator('h1, [class*="title"]')
      .first()
      .textContent()
      .catch(() => null);
    if (!title?.trim()) {
      const pageTitle = await page.title();
      title = pageTitle?.replace(/\s*[-—]\s*(飞书云文档|飞书|Lark).*$/i, '').trim() || null;
    }
    // strip zero-width / bidi control chars Feishu sprinkles in
    if (title) {
      title = title
        .replace(/[​-‏‪-‮⁠-⁯﻿]/g, '')
        .trim();
    }

    if (type === 'docx' || type === 'wiki' || type === 'docs') {
      const html = await page.evaluate(() => {
        const sels = ['.docx-render', '[class*="docx-page"]', '.doc-render', 'main'];
        for (const s of sels) {
          const el = document.querySelector(s);
          if (el) return el.innerHTML;
        }
        return document.body.innerHTML;
      });
      const markdown = turndown.turndown(html);
      return { title: title?.trim() || null, type, url: page.url(), markdown };
    }

    if (type === 'sheet' || type === 'bitable') {
      const text = await page.evaluate(() => document.body.innerText.slice(0, 8000));
      return {
        title: title?.trim() || null,
        type,
        url: page.url(),
        markdown: `> ${type} — full extraction not yet supported, raw text dump:\n\n${text}`,
      };
    }

    const text = await page.evaluate(() => document.body.innerText.slice(0, 8000));
    return {
      title: title?.trim() || null,
      type,
      url: page.url(),
      markdown: text,
    };
  } finally {
    await page.close();
  }
}
