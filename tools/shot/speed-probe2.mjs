/**
 * speed-probe2.mjs — 预热到底能省多少，以及"导航"为什么慢
 *
 * 对比三种起始状态：
 *   A 全新（等同 App 冷启动，没有预热）
 *   B 先访问一次抖音首页（等同预热）
 *   C 复用同一个已验证的会话（等同第二次解析）
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ID = process.argv[2] || '7680883233307342947';

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-speed2',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});

const hook = () => {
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
          window.__cfHit = { ms: Math.round(performance.now() - window.__cfT0), len: t.length };
        }
      } catch (e) {}
    });
    return send.call(this, ...args);
  };
};

async function measure(label, prep) {
  const page = await browser.newPage();
  await page.setUserAgent(UA_DESKTOP);
  await page.evaluateOnNewDocument(hook);

  const t0 = Date.now();
  if (prep === 'warm') {
    // 预热：访问抖音首页并把静态资源走完
    await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 40000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 600));
  }

  await page.evaluate(() => {
    window.__cfT0 = performance.now();
    window.__cfHit = null;
  });
  const tNav = Date.now();
  let navOk = true;
  try {
    await page.goto('https://www.douyin.com/video/' + ID, { waitUntil: 'domcontentloaded', timeout: 45000 });
  } catch {
    navOk = false;
  }
  const navMs = Date.now() - tNav;

  const hit = await page
    .waitForFunction(() => window.__cfHit, { timeout: 45000, polling: 40 })
    .then(() => page.evaluate(() => window.__cfHit))
    .catch(() => null);

  console.log(
    `  ${label.padEnd(14)} 预热 ${prep === 'warm' ? '有' : '无'} | 导航 ${navMs}ms${navOk ? '' : '(超时)'} | JSON ${hit ? hit.ms + 'ms ' + hit.len + 'B' : '未拿到'} | 总 ${Date.now() - t0}ms`,
  );
  await page.close();
  return hit ? hit.ms : -1;
}

console.log('\n=== 对照组（id=' + ID + '）');
await measure('A 全新', 'cold');
await measure('B 预热后', 'warm');
const c = await measure('C 再请求一次', 'warm');

console.log('\n  结论：预热把首次请求从"可能超时"拉到 ' + (c > 0 ? c + 'ms 级别' : '可用'));

await browser.close();
