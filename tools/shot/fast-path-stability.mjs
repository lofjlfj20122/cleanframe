/**
 * fast-path-stability.mjs — fetch 方案到底稳不稳，测中位数
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const IDS = ['7665930064613199114', '7680883233307342947', '7717185394551355385'];

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-stab',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});
const page = await browser.newPage();
await page.setUserAgent(UA_DESKTOP);

const t0 = Date.now();
await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
const warmMs = Date.now() - t0;
await new Promise((r) => setTimeout(r, 1500));
console.log(`\n  预热一次: ${warmMs}ms\n`);

const times = [];
for (let round = 1; round <= 3; round += 1) {
  for (const id of IDS) {
    const t = Date.now();
    const r = await page.evaluate(async (awemeId) => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15000);
      try {
        const res = await fetch(
          'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' +
            awemeId,
          { credentials: 'include', signal: ctl.signal },
        );
        const txt = await res.text();
        return { ok: txt.includes('aweme_detail'), len: txt.length };
      } catch (e) {
        return { ok: false, err: String(e).slice(0, 30) };
      } finally {
        clearTimeout(timer);
      }
    }, id);
    const ms = Date.now() - t;
    times.push(ms);
    console.log(`  r${round} ${id.slice(0, 8)}…  ${String(ms).padStart(5)}ms  ok=${r.ok} ${r.len || 0}B`);
  }
}

times.sort((a, b) => a - b);
const med = times[Math.floor(times.length / 2)];
const p90 = times[Math.floor(times.length * 0.9)] || times[times.length - 1];
console.log(`\n  中位数 ${med}ms | P90 ${p90}ms | 最快 ${times[0]}ms | 最慢 ${times[times.length - 1]}ms`);
console.log(`  加上预热 ${warmMs}ms，首次总耗时约 ${warmMs + times[0]}ms\n`);

await browser.close();
