/**
 * first-parse2.mjs — 复刻"探测式预热"的完整流程，量首次与二次
 *
 * 与 MainActivity 现在的逻辑一致：
 *   1. 启动后 300ms 开始加载 /user/self
 *   2. 反复试 fetch 一个已知作品，成功即视为就绪（最多 24 次 × 250ms）
 *   3. 用户点提取时若还没就绪，最多等 2s
 *   4. 走会话 fetch
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WARMUP = 'https://www.douyin.com/hot';
const PROBE = '7665930064613199114';
const TARGET = '7680883233307342947';

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-first2',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});

const fetchDetail = (page, id, timeout = 4000) =>
  page.evaluate(
    async ({ id, timeout }) => {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeout);
      try {
        const res = await fetch(
          'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' +
            id,
          { credentials: 'include', signal: ctl.signal },
        );
        const txt = await res.text();
        return txt.includes('aweme_detail') ? { ok: true, len: txt.length } : { ok: false, len: txt.length };
      } catch (e) {
        return { ok: false, err: String(e).slice(0, 24) };
      } finally {
        clearTimeout(t);
      }
    },
    { id, timeout },
  );

async function scenario(label, clickDelay) {
  const page = await browser.newPage();
  await page.setUserAgent(UA_DESKTOP);
  const t0 = Date.now();

  // 后台预热（不 await）
  const nav = page.goto(WARMUP, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  let ready = false;
  let readyAt = -1;

  const warmLoop = (async () => {
    await nav;
    for (let i = 0; i < 24; i += 1) {
      const r = await fetchDetail(page, PROBE, 1500);
      if (r.ok) {
        ready = true;
        readyAt = Date.now() - t0;
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    ready = true;
    readyAt = -2;
  })();

  await new Promise((r) => setTimeout(r, clickDelay));
  const clickAt = Date.now() - t0;

  const waitStart = Date.now();
  while (!ready && Date.now() - waitStart < 2000) await new Promise((r) => setTimeout(r, 50));
  const waited = Date.now() - waitStart;

  const tF = Date.now();
  const r = await fetchDetail(page, TARGET, 4000);
  console.log(
    `  ${label.padEnd(22)} 点提取@${clickAt}ms | 预热就绪@${readyAt}ms | 等待${waited}ms | 本次${Date.now() - tF}ms | 总${Date.now() - t0}ms | ok=${r.ok}`,
  );
  warmLoop.catch(() => {});
  await page.close();
  return { total: Date.now() - t0, ok: r.ok };
}

console.log('\n=== 探测式预热 ===');
const res = [];
for (const d of [700, 1100, 1600]) {
  res.push(await scenario(`用户 ${d}ms 后点`, d));
}

const okAll = res.every((x) => x.ok);
const avg = Math.round(res.reduce((a, b) => a + b.total, 0) / res.length);
console.log(`\n  首次平均 ${avg}ms | 全部成功=${okAll}`);

await browser.close();
