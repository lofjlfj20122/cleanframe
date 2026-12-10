import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('E:/deepseek/cleanframe/tmp/shots');
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-profile3',
  args: ['--no-sandbox', '--allow-file-access-from-files'],
  defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', e.message));

// 模拟 App 内环境：注入原生桥，返回一个图集作品
await page.evaluateOnNewDocument(() => {
  const images = Array.from({ length: 9 }, (_, i) => ({
    url: 'https://p3-pc-sign.douyinpic.com/obj/tos-cn-p-0015/test' + i + '?x=1',
  }));
  window.CleanFrame = {
    parse: () => {
      const payload = {
        ok: true,
        elapsedMs: 640,
        source: 'native',
        item: {
          awemeId: '7665930064613199114',
          type: 'images',
          desc: '周末去了海边，把这一组随手拍的胶片色调照片放上来，一共九张。',
          author: { nickname: '海边的猫', avatar: '', uid: '' },
          cover: '',
          durationSec: 0,
          width: 1080,
          height: 1440,
          stats: { digg: 12300, comment: 421, collect: 9900, share: 0 },
          video: { uri: '', cleanUrl: '', watermarkUrl: '', ratios: [] },
          images,
          music: { url: '', title: '' },
        },
      };
      setTimeout(() => window.__cfNativeParse('c1', JSON.stringify(payload)), 60);
      return 'c1';
    },
    save: (u, n) => console.log('save', n),
    readClipboard: () => 'https://v.douyin.com/aAQgycBvBp0/',
    copyText: () => {},
    openUrl: () => {},
  };
});

await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded' });
await sleep(800);
await page.evaluate(() => {
  document.querySelector('#linkInput').value = 'https://v.douyin.com/aAQgycBvBp0/';
});
await page.click('#parseBtn');
await page.waitForFunction(() => !!document.querySelector('.card .gallery'), { timeout: 10000 });
await sleep(900);
await page.screenshot({ path: path.join(outDir, 'v7-images-light.png') });

await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
await sleep(400);
await page.screenshot({ path: path.join(outDir, 'v8-images-dark.png') });

const info = await page.evaluate(() => ({
  tiles: document.querySelectorAll('.gallery a').length,
  buttons: [...document.querySelectorAll('.dl-row .btn, .btn.sub')].map((b) => b.textContent.trim()),
  badge: (document.querySelector('.thumb .badge') || {}).textContent,
}));
console.log(JSON.stringify(info, null, 2));
await browser.close();
