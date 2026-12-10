/**
 * fast-path-probe.mjs — 能否做到「只热一次，之后每次 ~1.9 秒」
 *
 * 假设：页面加载一次后，会话里就有 ttwid / msToken / 签名脚本。
 * 之后在同一个页面上下文里直接 fetch 详情接口，不需要重新导航。
 *
 * 关键还要验证：换一个作品 id 也能 fetch 成功（不是靠页面当前那部的上下文）。
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const IDS = ['7665930064613199114', '7680883233307342947', '7717185394551355385'];

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-fast',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});
const page = await browser.newPage();
await page.setUserAgent(UA_DESKTOP);

const t0 = Date.now();
// 只加载一次首页（相当于 App 里的预热）
await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
console.log(`  预热（首页一次）          ${Date.now() - t0}ms`);

// 等页面把签名脚本准备好
await new Promise((r) => setTimeout(r, 1500));

for (const id of IDS) {
  const t = Date.now();
  const r = await page.evaluate(async (awemeId) => {
    try {
      const url =
        'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' +
        awemeId;
      const res = await fetch(url, { credentials: 'include' });
      const txt = await res.text();
      let desc = '';
      let uri = '';
      try {
        const d = JSON.parse(txt).aweme_detail;
        if (d) {
          desc = String(d.desc || '').slice(0, 24);
          uri = (d.video && d.video.play_addr && d.video.play_addr.uri) || '';
        }
      } catch {}
      return { status: res.status, len: txt.length, has: txt.includes('aweme_detail'), desc, uri: uri.slice(0, 18) };
    } catch (e) {
      return { err: String(e).slice(0, 60) };
    }
  }, id);
  console.log(`  fetch ${id.slice(0, 8)}…  ${String(Date.now() - t).padStart(5)}ms  ${JSON.stringify(r)}`);
}

/* 再验一次：不重新导航，连续第二次是否更快（连接复用） */
const t2 = Date.now();
await page.evaluate(async (awemeId) => {
  const res = await fetch(
    'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' +
      awemeId,
    { credentials: 'include' },
  );
  await res.text();
}, IDS[0]);
console.log(`  同一条重复 fetch          ${Date.now() - t2}ms`);

await browser.close();
