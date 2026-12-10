/**
 * speed-probe.mjs — 用 App 内同一条链路，逐段计时找出慢在哪
 *
 * 复刻 MainActivity 的做法：隐藏 WebView 打开作品页，
 * 注入 XHR 钩子截 detail JSON。这里用 puppeteer 精确计时每个阶段。
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CASES = process.argv.slice(2);
const IDS = CASES.length ? CASES : ['7665930064613199114', '7680883233307342947'];

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-speed',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});

// 复用同一个 page，模拟 App 里复用同一个隐藏 WebView（有 cookie 与 JS 上下文缓存）
const page = await browser.newPage();
await page.setUserAgent(UA_DESKTOP);

await page.evaluateOnNewDocument(() => {
  window.__cfT0 = performance.now();
  window.__cfHit = null;
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) {
    this.__cfUrl = String(u);
    return open.call(this, m, u, ...rest);
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      try {
        if (!/aweme\/v1\/web\/aweme\/detail/.test(this.__cfUrl || '')) return;
        const t = this.responseText || '';
        if (t && t.indexOf('aweme_detail') >= 0 && !window.__cfHit) {
          window.__cfHit = { ms: performance.now() - window.__cfT0, len: t.length };
        }
      } catch (e) {}
    });
    return send.call(this, ...args);
  };
});

for (const id of IDS) {
  const rows = [];

  for (let run = 1; run <= 2; run += 1) {
    const url = 'https://www.douyin.com/video/' + id;
    const t0 = Date.now();
    await page.evaluate(() => {
      window.__cfT0 = performance.now();
      window.__cfHit = null;
    });

    let navMs = 0;
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
      navMs = Date.now() - t0;
    } catch (e) {
      navMs = -1;
    }

    const hit = await page
      .waitForFunction(() => window.__cfHit, { timeout: 40000, polling: 50 })
      .then(() => page.evaluate(() => window.__cfHit))
      .catch(() => null);

    rows.push({
      run,
      navMs,
      hitMs: hit ? Math.round(hit.ms) : -1,
      bytes: hit ? hit.len : 0,
      totalMs: Date.now() - t0,
    });
  }

  console.log('\n=== ' + id);
  for (const r of rows) {
    console.log(
      `  第${r.run}次: 导航 ${r.navMs}ms | JSON 到达 ${r.hitMs}ms | 总计 ${r.totalMs}ms | ${r.bytes}B`,
    );
  }
}

await browser.close();
