import puppeteer from 'puppeteer-core';
import https from 'node:https';

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function get(url, headers = {}) {
  return new Promise((res, rej) => {
    const q = https.request(url, { headers }, res);
    q.setTimeout(15000, () => q.destroy(new Error('timeout')));
    q.on('error', rej);
    q.end();
  });
}
const text = (r) =>
  new Promise((x) => {
    const b = [];
    r.on('data', (c) => b.push(c));
    r.on('end', () => x(Buffer.concat(b).toString('utf8')));
  });

const share = process.argv[2];
if (!share) {
  console.log('用法: node probe-ks-atlas.mjs <快手图集分享链接>');
  process.exit(0);
}

const r0 = await get(share, { 'User-Agent': UA });
r0.resume();
let pageUrl = r0.headers.location ? new URL(r0.headers.location, share).toString() : share;
console.log('跳转 ->', pageUrl.slice(0, 120));

const r1 = await get(pageUrl, { 'User-Agent': UA });
const html = await text(r1);
console.log('静态 HTML:', html.length, 'B');

for (const kw of ['INIT_STATE', 'atlas', 'mainMvUrls', 'coverUrls', 'photoId']) {
  const i = html.indexOf(kw);
  const isEmptyInit = kw === 'INIT_STATE' && i >= 0 && /INIT_STATE\s*=\s*\{\s*\}/.test(html.slice(i, i + 40));
  console.log(`  ${kw.padEnd(12)} ${i < 0 ? '无' : isEmptyInit ? '空对象 {}' : i + ' → ' + html.slice(i, i + 90).replace(/\s+/g, ' ')}`);
}

// 用浏览器真实渲染一次，看渲染后能不能拿到
console.log('\n用浏览器渲染…');
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-ks-atlas',
  args: ['--no-sandbox'],
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
await page.goto(pageUrl, { waitUntil: 'networkidle2', timeout: 30000 });
await new Promise((r) => setTimeout(r, 3000));

const imgs = await page.evaluate(() =>
  [...document.querySelectorAll('img')]
    .map((i) => i.currentSrc || i.src)
    .filter((s) => /yximgs|kwimgs|kuaishou/.test(s) && s.length > 40),
);
const init = await page.evaluate(() => {
  const s = window.INIT_STATE;
  if (!s) return { exists: false };
  const keys = Object.keys(s);
  return { exists: true, keys: keys.slice(0, 6), size: JSON.stringify(s).length };
});

console.log('渲染后 image 数:', imgs.length);
imgs.slice(0, 6).forEach((u) => console.log('  ', u.slice(0, 100)));
console.log('INIT_STATE:', JSON.stringify(init).slice(0, 300));

await browser.close();
