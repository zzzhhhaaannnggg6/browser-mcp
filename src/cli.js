import { openContext, search, fetchDoc, checkSession, debugCookies, setTenant, getOrigin, listWiki } from './feishu.js';

const [, , cmd, ...args] = process.argv;

if (!cmd) {
  console.error('usage: node src/cli.js <search|fetch|status|cookies|set-tenant|origin> [args...]');
  process.exit(2);
}

const context = await openContext({ headless: true });

try {
  if (cmd === 'status') {
    const r = await checkSession(context);
    console.log(JSON.stringify(r, null, 2));
  } else if (cmd === 'search') {
    const query = args.join(' ');
    if (!query) throw new Error('search needs a query');
    const r = await search(context, query);
    console.log(JSON.stringify(r, null, 2));
  } else if (cmd === 'fetch') {
    const url = args[0];
    if (!url) throw new Error('fetch needs a URL');
    const r = await fetchDoc(context, url);
    console.log(`# ${r.title || '(untitled)'}\n\n_type_: ${r.type}\n_url_: ${r.url}\n\n---\n\n${r.markdown}`);
  } else if (cmd === 'list-wiki') {
    const url = args[0];
    if (!url) throw new Error('list-wiki needs a wiki URL');
    const r = await listWiki(context, url);
    console.log(JSON.stringify(r, null, 2));
  } else if (cmd === 'cookies') {
    const r = await debugCookies(context);
    console.log(JSON.stringify(r, null, 2));
  } else if (cmd === 'origin') {
    const o = await getOrigin(context);
    console.log(o);
  } else if (cmd === 'set-tenant') {
    const url = args[0];
    if (!url) throw new Error('set-tenant needs a URL (e.g. https://xxx.feishu.cn)');
    const o = setTenant(url);
    console.log(`saved tenant: ${o}`);
  } else if (cmd === 'debug-search') {
    const query = args.join(' ') || 'test';
    const origin = await getOrigin(context);
    const candidates = [
      `${origin}/search/result?query=${encodeURIComponent(query)}`,
      `${origin}/search?q=${encodeURIComponent(query)}`,
      `${origin}/search?query=${encodeURIComponent(query)}`,
      `${origin}/wiki/search?query=${encodeURIComponent(query)}`,
    ];
    const page = await context.newPage();
    for (const url of candidates) {
      console.log(`\n=== Trying: ${url}`);
      try {
        const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        const finalUrl = page.url();
        const title = await page.title();
        const status = resp?.status();
        const docLinks = await page.$$eval(
          'a[href*="/docx/"], a[href*="/wiki/"], a[href*="/sheets/"], a[href*="/base/"], a[href*="/docs/"]',
          (els) => els.slice(0, 5).map((a) => ({ text: a.innerText.trim().slice(0, 80), href: a.href }))
        );
        const body = await page.evaluate(() => document.body.innerText.slice(0, 400));
        console.log(JSON.stringify({ status, finalUrl, title, docLinks, bodyPreview: body }, null, 2));
      } catch (err) {
        console.log(`ERROR: ${err.message}`);
      }
    }
    await page.close();
  } else if (cmd === 'debug-home') {
    const origin = await getOrigin(context);
    const page = await context.newPage();
    console.log(`navigating to ${origin}/`);
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const finalUrl = page.url();
    const title = await page.title();
    // Find any visible <input> + their placeholders
    const inputs = await page.$$eval('input', (els) =>
      els.slice(0, 20).map((el) => ({
        type: el.type,
        placeholder: el.placeholder,
        name: el.name,
        ariaLabel: el.getAttribute('aria-label'),
        className: el.className?.toString()?.slice(0, 100),
      }))
    );
    // Find anything that looks search-related
    const searchEls = await page.$$eval(
      '[class*="search" i], [class*="Search"], [aria-label*="搜索"], [aria-label*="search" i]',
      (els) =>
        els.slice(0, 10).map((el) => ({
          tag: el.tagName,
          className: el.className?.toString()?.slice(0, 100),
          ariaLabel: el.getAttribute('aria-label'),
          text: el.innerText?.slice(0, 50),
        }))
    );
    const out = `/tmp/feishu-home-${Date.now()}.png`;
    await page.screenshot({ path: out, fullPage: false });
    console.log(JSON.stringify({ finalUrl, title, inputs, searchEls, screenshot: out }, null, 2));
    await page.close();
  } else if (cmd === 'debug-wiki') {
    const url = args[0];
    if (!url) throw new Error('debug-wiki needs a wiki URL');
    const page = await context.newPage();
    console.log(`navigating to ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(2500);

    // Look at the left sidebar / tree structure
    const sidebarCandidates = [
      '.tree',
      '[class*="tree" i]',
      '[class*="Tree"]',
      '[class*="sidebar" i]',
      '[class*="Sidebar"]',
      '[class*="catalog" i]',
      'aside',
      'nav',
    ];
    for (const sel of sidebarCandidates) {
      const els = await page.$$(sel);
      if (els.length === 0) continue;
      const info = await page.$$eval(
        sel,
        (els) =>
          els.slice(0, 3).map((el) => ({
            tag: el.tagName,
            className: el.className?.toString()?.slice(0, 150),
            childCount: el.children.length,
            anchorCount: el.querySelectorAll('a').length,
            firstAnchors: Array.from(el.querySelectorAll('a'))
              .slice(0, 5)
              .map((a) => ({
                text: a.innerText.trim().slice(0, 60),
                href: a.href,
              })),
          }))
      );
      console.log(`\n=== ${sel}: ${els.length} match(es)`);
      console.log(JSON.stringify(info, null, 2));
    }

    // Detailed look at tree node structure
    const treeNodes = await page.$$eval(
      '.wiki-space-detail-directory-tree-wrapper *',
      (els) =>
        els
          .filter(
            (el) =>
              el.children.length === 0 ||
              (el.tagName === 'DIV' &&
                (el.className?.toString() || '').toLowerCase().includes('tree'))
          )
          .slice(0, 30)
          .map((el) => {
            const dataAttrs = {};
            for (const a of el.attributes) {
              if (a.name.startsWith('data-')) dataAttrs[a.name] = a.value;
            }
            return {
              tag: el.tagName,
              className: el.className?.toString()?.slice(0, 120),
              text: (el.innerText || '').trim().slice(0, 60),
              dataAttrs,
            };
          })
    );
    console.log('\n=== directory tree leaves:');
    console.log(JSON.stringify(treeNodes, null, 2));

    // also try: every element with role=treeitem
    const treeitems = await page.$$eval('[role="treeitem"]', (els) =>
      els.slice(0, 30).map((el) => {
        const dataAttrs = {};
        for (const a of el.attributes) {
          if (a.name.startsWith('data-') || a.name === 'aria-label')
            dataAttrs[a.name] = a.value;
        }
        return {
          text: (el.innerText || '').trim().slice(0, 80),
          dataAttrs,
        };
      })
    );
    console.log(`\n=== role="treeitem": ${treeitems.length} match(es)`);
    console.log(JSON.stringify(treeitems, null, 2));

    const out = `/tmp/feishu-wiki-${Date.now()}.png`;
    await page.screenshot({ path: out, fullPage: false });
    console.log(`\nscreenshot: ${out}`);
    await page.close();
  } else if (cmd === 'debug-click-search') {
    const query = args.join(' ') || '测试';
    const origin = await getOrigin(context);
    const page = await context.newPage();
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(2000);

    console.log('clicking .wiki-search-entry-item');
    await page.click('.wiki-search-entry-item').catch((e) => console.log('click err:', e.message));
    await page.waitForTimeout(1500);

    const inputs = await page.$$eval('input', (els) =>
      els
        .filter((el) => el.offsetParent !== null)
        .slice(0, 20)
        .map((el) => ({
          placeholder: el.placeholder,
          ariaLabel: el.getAttribute('aria-label'),
          className: el.className?.toString()?.slice(0, 100),
          type: el.type,
        }))
    );
    console.log('visible inputs after click:');
    console.log(JSON.stringify(inputs, null, 2));

    // Look for an input that's clearly the search box
    const searchInputSel =
      'input[placeholder*="搜索" i], input[placeholder*="search" i], input[type="search"]';
    const found = await page.$(searchInputSel);
    if (found) {
      console.log(`typing into ${searchInputSel}`);
      await found.fill(query);
      await page.waitForTimeout(2500);
    } else {
      console.log('no clear search input found, trying focused element keyboard.type');
      await page.keyboard.type(query, { delay: 30 });
      await page.waitForTimeout(2500);
    }

    const out = `/tmp/feishu-search-${Date.now()}.png`;
    await page.screenshot({ path: out, fullPage: false });
    console.log(`screenshot: ${out}`);

    // Capture anything that looks like a result
    const docLinks = await page.$$eval(
      'a[href*="/docx/"], a[href*="/wiki/"], a[href*="/sheets/"], a[href*="/base/"], a[href*="/file/"]',
      (els) =>
        els.slice(0, 15).map((a) => ({ text: a.innerText.trim().slice(0, 100), href: a.href }))
    );
    console.log('doc links found:');
    console.log(JSON.stringify(docLinks, null, 2));

    // Capture any result-container-like elements
    const resultLikes = await page.$$eval(
      '[class*="result" i], [class*="Result"], [class*="search-list" i], [role="listitem"]',
      (els) => els.slice(0, 5).map((el) => ({
        className: el.className?.toString()?.slice(0, 120),
        text: el.innerText?.slice(0, 150),
      }))
    );
    console.log('result-like containers:');
    console.log(JSON.stringify(resultLikes, null, 2));

    await page.close();
  } else if (cmd === 'debug-modal-search') {
    const query = args.join(' ') || '测试';
    const origin = await getOrigin(context);
    const page = await context.newPage();
    console.log(`navigating to ${origin}/`);
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(2000);

    console.log(`pressing Meta+K`);
    await page.keyboard.press('Meta+K');
    await page.waitForTimeout(1000);

    // Find any focused / visible search input now
    const inputs = await page.$$eval('input', (els) =>
      els
        .filter((el) => el.offsetParent !== null) // visible
        .slice(0, 20)
        .map((el) => ({
          placeholder: el.placeholder,
          ariaLabel: el.getAttribute('aria-label'),
          className: el.className?.toString()?.slice(0, 100),
        }))
    );
    console.log('visible inputs after Meta+K:');
    console.log(JSON.stringify(inputs, null, 2));

    // try to fill the focused input
    try {
      await page.keyboard.type(query, { delay: 30 });
      await page.waitForTimeout(2500);
    } catch (e) {
      console.log(`keyboard.type error: ${e.message}`);
    }

    const out = `/tmp/feishu-modal-${Date.now()}.png`;
    await page.screenshot({ path: out, fullPage: false });
    console.log(`screenshot: ${out}`);

    // dump any links found
    const docLinks = await page.$$eval(
      'a[href*="/docx/"], a[href*="/wiki/"], a[href*="/sheets/"], a[href*="/base/"]',
      (els) => els.slice(0, 10).map((a) => ({ text: a.innerText.trim().slice(0, 80), href: a.href }))
    );
    console.log('doc links:');
    console.log(JSON.stringify(docLinks, null, 2));

    await page.close();
  } else if (cmd === 'debug-screenshot') {
    const query = args.join(' ') || 'test';
    const origin = await getOrigin(context);
    const url = args[0]?.startsWith('http')
      ? args[0]
      : `${origin}/search/result?query=${encodeURIComponent(query)}`;
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const out = `/tmp/feishu-debug-${Date.now()}.png`;
    await page.screenshot({ path: out, fullPage: true });
    console.log(`screenshot saved: ${out}`);
    console.log(`final URL: ${page.url()}`);
    await page.close();
  } else {
    throw new Error(`unknown command: ${cmd}`);
  }
} catch (err) {
  console.error('error:', err.message);
  process.exitCode = 1;
} finally {
  await context.close();
}
