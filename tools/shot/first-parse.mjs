/**
 * first-parse.mjs — 模拟 App 的真实首次流程，量出用户实际等待时间
 *
 * 流程与 MainActivity 一致：
 *   1. 启动（t=0）立刻开始预热 /user/self
 *   2. 用户在 t≈1s 点提取（模拟真实操作节奏）
 *   3. 若预热未完成，最多等 2s
 *   4. 会话 fetch
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ID = process.argv[2] || '7665930064613199114';
const WARMUP = 'https://www.douyin.com/user/self';

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-first',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});

async function attempt(label, userClickDelay) {
  const page = await browser.newPage();
  await page.setUserAgent(UA_DESKTOP);

  const t0 = Date.now();
  // 预热（不 await，模拟后台进行）
  const warm = page.goto(WARMUP, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  let warmDone = false;
  warm.then(() => {
    warmDone = true;
  });

  await new Promise((r) => setTimeout(r, userClickDelay));
  const clickAt = Date.now() - t0;

  // 等预热（最多 2s，和 Java 侧一致）
  const waitStart = Date.now();
  while (!warmDone && Date.now() - waitStart < 2000) {
    await new Promise((r) => setTimeout(r, 50));
  }
  const waitedForWarm = Date.now() - waitStart;

  // 再给签名脚本一点时间（Java 里固定 1.2s，这里等页面稳定）
  if (!warmDone) await warm;
  await new Promise((r) => setTimeout(r, 400));

  const tFetch = Date.now();
  const r = await page.evaluate(async (id) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12000);
    try {
      const res = await fetch(
        'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' +
          id,
        { credentials: 'include', signal: ctl.signal },
      );
      const txt = await res.text();
      return { ok: txt.includes('aweme_detail'), len: txt.length };
    } catch (e) {
      return { ok: false, err: String(e).slice(0, 30) };
    } finally {
      clearTimeout(t);
    }
  }, ID);
  const fetchMs = Date.now() - tFetch;

  console.log(
    `  ${label.padEnd(26)} 点提取 @${clickAt}ms | 等预热 ${waitedForWarm}ms | fetch ${fetchMs}ms | 总计 ${Date.now() - t0}ms | ok=${r.ok}`,
  );
  await page.close();
  return Date.now() - t0;
}

console.log('\n=== 首次解析：用户实际等待 ===');
const totals = [];
for (const d of [600, 1000, 1500]) {
  totals.push(await attempt(`用户 ${d}ms 后点提取`, d));
}

console.log(`\n  首次平均 ${Math.round(totals.reduce((a, b) => a + b, 0) / totals.length)}ms`);

/* 第二次：同一会话，重新开页但复用了内核与 cookie */
const page = await browser.newPage();
await page.setUserAgent(UA_DESKTOP);
await page.goto(WARMUP, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 1200));
const t2 = Date.now();
await page.evaluate(async (id) => {
  const res = await fetch(
    'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' + id,
    { credentials: 'include' },
  );
  await res.text();
}, '7680883233307342947');
console.log(`  换个作品再解析（会话已热）  ${Date.now() - t2}ms\n`);

await browser.close();
