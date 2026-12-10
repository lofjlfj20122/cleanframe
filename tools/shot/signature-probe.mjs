/**
 * signature-probe.mjs — 到底卡在哪一步？能否把 1.7s 再压低
 *
 * 观察：预告 1.7~1.9s 里，有多少是网络（HTML 文档），
 * 有多少是 JS 执行（签名脚本初始化）。
 *
 * 手段：记录导航各阶段时间点 + 在页面里探测签名函数何时可用。
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ID = '7665930064613199114';

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-sig',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});

for (const target of ['https://www.douyin.com/', 'https://www.douyin.com/user/self']) {
  const page = await browser.newPage();
  await page.setUserAgent(UA_DESKTOP);

  const t0 = Date.now();
  const marks = {};

  page.on('response', (res) => {
    const u = res.url();
    if (u === target && !marks.html) marks.html = Date.now() - t0;
    if (/webmssdk|bdms|a_bogus|sign/i.test(u) && !marks.sdk) marks.sdk = Date.now() - t0;
  });

  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  marks.domReady = Date.now() - t0;

  // 轮询：什么时候 fetch 才开始成功
  let firstOk = -1;
  for (let i = 0; i < 40; i += 1) {
    const ok = await page
      .evaluate(async (id) => {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 3000);
        try {
          const r = await fetch(
            'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' +
              id,
            { credentials: 'include', signal: ctl.signal },
          );
          const txt = await r.text();
          return txt.includes('aweme_detail');
        } catch {
          return false;
        } finally {
          clearTimeout(t);
        }
      }, ID)
      .catch(() => false);
    if (ok) {
      firstOk = Date.now() - t0;
      break;
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  console.log(`\n  ${target}`);
  console.log(`    HTML 文档到达   ${marks.html ?? '-'}ms`);
  console.log(`    SDK/签名脚本    ${marks.sdk ?? '-'}ms`);
  console.log(`    DOMContentLoaded ${marks.domReady}ms`);
  console.log(`    首次 fetch 成功  ${firstOk < 0 ? '未成功' : firstOk + 'ms'}`);

  await page.close();
}

await browser.close();
