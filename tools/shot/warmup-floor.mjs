/**
 * warmup-floor.mjs — 预热到底有没有下限？换个思路：直接导航到目标作品页
 *
 * 现在两条路：
 *   预热 /user/self (1.4s) + fetch (0.4s) = 1.8s
 *   直接导航到目标作品页再截获            = 3~5s
 *
 * 但还有第三条：预热一个"最轻、又能最快出签名脚本"的路径。
 * 测几个候选，找出签名脚本就位最快的那个。
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PROBE = '7665930064613199114';

const CANDIDATES = [
  'https://www.douyin.com/user/self',
  'https://www.douyin.com/discover',
  'https://www.douyin.com/hot',
  'https://www.douyin.com/video/7665930064613199114',
];

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-floor',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});

console.log('\n=== 预热页候选：谁最快让签名脚本可用 ===\n');

for (const url of CANDIDATES) {
  const page = await browser.newPage();
  await page.setUserAgent(UA_DESKTOP);
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  const navMs = Date.now() - t0;

  let readyAt = -1;
  for (let i = 0; i < 30; i += 1) {
    const ok = await page
      .evaluate(async ({ id, timeout }) => {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), timeout);
        try {
          const res = await fetch(
            'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' +
              id,
            { credentials: 'include', signal: ctl.signal },
          );
          const txt = await res.text();
          return txt.includes('aweme_detail');
        } catch {
          return false;
        } finally {
          clearTimeout(t);
        }
      }, { id: PROBE, timeout: 1500 })
      .catch(() => false);
    if (ok) {
      readyAt = Date.now() - t0;
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  const label = url.replace('https://www.douyin.com', '');
  console.log(`  ${label.padEnd(22)} 导航 ${String(navMs).padStart(5)}ms | 可用 ${readyAt < 0 ? '未成功' : readyAt + 'ms'}`);
  await page.close();
}

await browser.close();
console.log('');
