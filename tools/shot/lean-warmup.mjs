/**
 * lean-warmup.mjs — 首次到底能不能更快？
 *
 * 关键疑问：会话内 fetch 之所以成功，是因为服务端校验 cookie（ttwid），
 * 还是因为页面里跑了签名脚本（a_bogus）？
 *
 * 如果只要 cookie，那么预热就不必加载整个抖音首页这个重型 SPA，
 * 访问一个极轻的同域响应拿到 cookie 就够了 —— 首次能快一大截。
 *
 * 三组对照：
 *   A 只取 ttwid 接口（不加载任何页面），再在 about:blank 里 fetch —— 预期失败（跨域）
 *   B 加载一个极轻的同域页面（robots.txt），再 fetch
 *   C 加载完整首页，再 fetch（现在的做法）
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ID = '7665930064613199114';

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-lean',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});

async function tryFetch(page) {
  return page.evaluate(async (id) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    try {
      const res = await fetch(
        'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' +
          id,
        { credentials: 'include', signal: ctl.signal },
      );
      const t = await res.text();
      return { status: res.status, len: t.length, ok: t.includes('aweme_detail') };
    } catch (e) {
      return { err: String(e).slice(0, 40) };
    } finally {
      clearTimeout(timer);
    }
  }, ID);
}

async function run(label, prepare) {
  const page = await browser.newPage();
  await page.setUserAgent(UA_DESKTOP);
  const t0 = Date.now();
  await prepare(page);
  const warmMs = Date.now() - t0;

  const t1 = Date.now();
  const r = await tryFetch(page);
  const fetchMs = Date.now() - t1;

  console.log(
    `  ${label.padEnd(22)} 预热 ${String(warmMs).padStart(5)}ms | fetch ${String(fetchMs).padStart(5)}ms | ${JSON.stringify(r)}`,
  );
  await page.close();
  return { warmMs, fetchMs, ok: r.ok, total: warmMs + fetchMs };
}

console.log('\n=== 预热代价对照 ===');

const a = await run('A 完全不加载页面', async (page) => {
  // 空白页：用于确认跨域 fetch 一定失败
  await page.goto('about:blank');
});

const b = await run('B 只取 robots.txt', async (page) => {
  await page.goto('https://www.douyin.com/robots.txt', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
});

const c = await run('C 极轻页面 favicon', async (page) => {
  // 一个只返回图片的地址，页面几乎不耗时
  await page.goto('https://www.douyin.com/favicon.ico', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
});

const d = await run('D 轻量路由 /user/self', async (page) => {
  await page.goto('https://www.douyin.com/user/self', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
});

const e = await run('E 完整首页（现在做法）', async (page) => {
  await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 800));
});

console.log('\n=== 结论 ===');
for (const [k, v] of [['A 空白', a], ['B robots', b], ['C favicon', c], ['D user/self', d], ['E 首页', e]]) {
  console.log(`  ${k.padEnd(12)} ok=${String(v.ok).padEnd(5)} 总 ${v.total}ms`);
}

await browser.close();
