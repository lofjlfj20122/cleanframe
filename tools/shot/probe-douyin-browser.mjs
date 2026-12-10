/**
 * probe-douyin-browser.mjs — 验证「真实浏览器会话」能否拿到抖音数据
 *
 * 抖音分享页的 SSR 数据已被移除（_ROUTER_DATA 里没有 videoInfoRes），
 * 服务端直连 aweme 接口全部 403/空。剩下唯一稳定的路是让页面自己的 JS
 * 跑起来，拦截它发出的 XHR —— 这里先确认这条 XHR 是否真的存在。
 */
import puppeteer from 'puppeteer-core';

const URLS = [
  'https://www.iesdouyin.com/share/video/7665930064613199114/',
  'https://www.iesdouyin.com/share/note/7680883233307342947/',
];

const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-probe-dy',
  args: ['--no-sandbox'],
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
});

for (const target of URLS) {
  const page = await browser.newPage();
  await page.setUserAgent(UA_MOBILE);

  const hits = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (!/aweme\/v1\/web|iteminfo|aweme\/detail|play_addr/.test(u)) return;
    let body = '';
    try {
      const t = await res.text();
      body = t.slice(0, 3000);
    } catch {}
    const hasPlay = body.includes('play_addr') || body.includes('"uri"');
    hits.push({ url: u.slice(0, 160), status: res.status(), len: body.length, hasPlay, sample: body.slice(0, 200) });
  });

  try {
    await page.goto(target, { waitUntil: 'networkidle2', timeout: 45000 });
  } catch (e) {
    console.log('goto 超时/失败:', e.message.slice(0, 80));
  }
  await new Promise((r) => setTimeout(r, 3000));

  // 页面里是否已经有渲染出来的数据
  const inPage = await page.evaluate(() => {
    const txt = document.documentElement.innerHTML;
    return {
      hasPlayAddr: txt.includes('play_addr'),
      hasUri: /"uri"\s*:\s*"v0/.test(txt),
      hasRouter: txt.includes('_ROUTER_DATA'),
      title: document.title.slice(0, 60),
      bodyLen: txt.length,
    };
  });

  console.log('\n=== ' + target);
  console.log('  页面内嵌:', JSON.stringify(inPage));
  console.log('  捕获 XHR:', hits.length, '条');
  for (const h of hits.slice(0, 6)) {
    console.log(`   ${h.status} ${h.hasPlay ? '[含play_addr]' : ''} ${h.url}`);
  }
  await page.close();
}

await browser.close();
