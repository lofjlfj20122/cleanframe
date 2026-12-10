/**
 * probe-douyin-video.mjs — 视频作品在浏览器里到底能不能拿到数据
 */
import puppeteer from 'puppeteer-core';

const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CASES = [
  { url: 'https://www.iesdouyin.com/share/video/7665930064613199114/', ua: UA_MOBILE, label: 'share/video (mobile UA)' },
  { url: 'https://www.douyin.com/video/7665930064613199114', ua: UA_DESKTOP, label: 'desktop /video (desktop UA)' },
  { url: 'https://www.iesdouyin.com/share/note/7680883233307342947/', ua: UA_MOBILE, label: 'share/note (mobile UA)' },
];

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-probe-dy2',
  args: ['--no-sandbox'],
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
});

for (const c of CASES) {
  const page = await browser.newPage();
  await page.setUserAgent(c.ua);
  const xhr = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (!/aweme\/v1\/web\/aweme|iteminfo|slides|note\/detail/.test(u)) return;
    let txt = '';
    try {
      txt = await res.text();
    } catch {}
    xhr.push({ u: u.slice(0, 120), s: res.status(), len: txt.length, play: txt.includes('play_addr') });
  });

  try {
    await page.goto(c.url, { waitUntil: 'networkidle2', timeout: 45000 });
  } catch (e) {
    console.log('  goto:', e.message.slice(0, 60));
  }
  await new Promise((r) => setTimeout(r, 3500));

  const info = await page.evaluate(() => {
    const html = document.documentElement.innerHTML;
    // 找页面里出现的第一个 v0... uri，能出现就说明数据到了
    const m = html.match(/"uri"\s*:\s*"(v0[0-9a-f]{10,})"/);
    const img = [...html.matchAll(/"(https?:[^"]*douyinpic[^"]*)"/g)].slice(0, 2).map((x) => x[1].slice(0, 90));
    return {
      title: document.title.slice(0, 50),
      len: html.length,
      hasPlayAddr: html.includes('play_addr'),
      uri: m ? m[1].slice(0, 40) : '',
      imgs: img,
      visibleText: (document.body.innerText || '').slice(0, 120).replace(/\s+/g, ' '),
    };
  });

  console.log('\n=== ' + c.label);
  console.log('  ', JSON.stringify(info, null, 0));
  console.log('   XHR/接口:', xhr.length ? JSON.stringify(xhr.slice(0, 4)) : '无');
  await page.close();
}

await browser.close();
