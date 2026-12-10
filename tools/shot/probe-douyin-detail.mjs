/**
 * probe-douyin-detail.mjs — 摸清 aweme/detail 的返回结构，为 Java 端实现做参照
 *
 * 浏览器会话里这个接口是 200 且带 play_addr；服务端直连是 403。
 * 差异来自 a_bogus 签名 + ttwid + msToken 等 cookie，所以 App 里也必须
 * 由 WebView 自己发请求，再把它拿到的 JSON 交回原生解析。
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ID = '7665930064613199114';

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-probe-dy3',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});
const page = await browser.newPage();
await page.setUserAgent(UA_DESKTOP);

let captured = null;
page.on('response', async (res) => {
  const u = res.url();
  if (!u.includes('aweme/v1/web/aweme/detail/')) return;
  if (captured) return;
  try {
    captured = await res.text();
  } catch {}
});

await page.goto('https://www.douyin.com/video/' + ID, { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 4000));

if (!captured) {
  console.log('没抓到 detail 响应');
  await browser.close();
  process.exit(1);
}

fs.writeFileSync('E:/deepseek/cleanframe/tmp/douyin-detail.json', captured, 'utf8');
console.log('已保存', captured.length, '字节');

const j = JSON.parse(captured);
const d = j.aweme_detail;
if (!d) {
  console.log('没有 aweme_detail，顶层字段:', Object.keys(j));
} else {
  const v = d.video || {};
  console.log('aweme_id:', d.aweme_id);
  console.log('desc:', String(d.desc || '').slice(0, 60));
  console.log('aweme_type:', d.aweme_type);
  console.log('images:', Array.isArray(d.images) ? d.images.length : 0);
  console.log('video.width/height:', v.width, v.height, 'duration:', v.duration);
  console.log('play_addr.uri:', v.play_addr && v.play_addr.uri);
  console.log('play_addr.url_list[0]:', v.play_addr && v.play_addr.url_list && v.play_addr.url_list[0]);
  console.log('bit_rate 档位:', (v.bit_rate || []).map((b) => `${b.gear_name || '?'}:${b.play_addr && b.play_addr.width}x${b.play_addr && b.play_addr.height}`).join(', ') || '无');
  console.log('author:', d.author && d.author.nickname);
}

await browser.close();
