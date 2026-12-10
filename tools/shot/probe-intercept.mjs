/**
 * probe-intercept.mjs — App 内可行性验证：加载抖音页面时把 detail JSON 截下来
 *
 * 模拟 WebView 的做法：普通 WebView（非 headless）同样会执行页面 JS，
 * 所以只要在页面开始加载时注入一段脚本，把 XMLHttpRequest 包一层，
 * 就能在 JSON 到达页面之前拿到它。
 *
 * 这里用 evaluateOnNewDocument 模拟注入，验证抓取与字段完整性。
 */
import puppeteer from 'puppeteer-core';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ID = process.argv[2] || '7665930064613199114';

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-probe-int',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});
const page = await browser.newPage();
await page.setUserAgent(UA_DESKTOP);

// 注入：把 XHR 的响应文本转发到 window.__cfGrab
await page.evaluateOnNewDocument(() => {
  window.__cfGrab = [];
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__cfUrl = String(url);
    return open.call(this, method, url, ...rest);
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      try {
        if (!/aweme\/v1\/web\/aweme\/detail/.test(this.__cfUrl || '')) return;
        const text = this.responseType === '' || this.responseType === 'text' ? this.responseText : '';
        if (text && text.indexOf('aweme_detail') >= 0) {
          window.__cfGrab.push(text);
          // 原生侧的真实做法：通过 JS 接口立刻回传，随后停止加载
          if (window.CleanFrame && window.CleanFrame.onDouyinJson) {
            window.CleanFrame.onDouyinJson(text);
          }
        }
      } catch (e) {}
    });
    return send.call(this, ...args);
  };
});

await page.goto('https://www.douyin.com/video/' + ID, { waitUntil: 'domcontentloaded', timeout: 60000 });
// 抓到就够，不用等页面全部跑完
await page
  .waitForFunction(() => window.__cfGrab && window.__cfGrab.length > 0, { timeout: 35000 })
  .catch(() => {});
await new Promise((r) => setTimeout(r, 1500));

const res = await page.evaluate(() => {
  const arr = window.__cfGrab || [];
  if (!arr.length) return { ok: false };
  let d = null;
  try {
    d = JSON.parse(arr[0]).aweme_detail;
  } catch {}
  if (!d) return { ok: false, why: 'no aweme_detail' };
  const v = d.video || {};
  return {
    ok: true,
    count: arr.length,
    awemeId: d.aweme_id,
    desc: String(d.desc || '').slice(0, 40),
    uri: (v.play_addr && v.play_addr.uri) || '',
    direct: ((v.play_addr && v.play_addr.url_list) || [])[0] || '',
    w: v.width,
    h: v.height,
    duration: v.duration,
    imageCount: Array.isArray(d.images) ? d.images.length : 0,
    gears: (v.bit_rate || []).filter((b) => b.gear_name).slice(0, 4).map((b) => b.gear_name),
  };
});

console.log(JSON.stringify(res, null, 2));
await browser.close();
