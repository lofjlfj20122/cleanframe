/**
 * compare-speed.mjs — 老路 vs 新路，摆在一起量化差距
 *
 * 老路（以前 0.6~1.5 秒）：直接 GET 分享页，数据内嵌在 HTML 里
 * 新路（现在 2~5 秒）：必须跑真实浏览器会话，等页面自己发出带签名的请求
 *
 * 这个脚本把两条路都跑一遍，让差距看得见。
 */
const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const ID = process.argv[2] || '7665930064613199114';

async function timeit(label, fn) {
  const t0 = Date.now();
  let out;
  try {
    out = await fn();
  } catch (e) {
    out = 'ERR ' + e.message.slice(0, 50);
  }
  const ms = Date.now() - t0;
  console.log(`  ${label.padEnd(34)} ${String(ms).padStart(6)}ms   ${out}`);
  return { ms, out };
}

async function get(url, headers = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA_MOBILE, ...headers }, signal: ctl.signal });
    const txt = await r.text();
    return { status: r.status, len: txt.length, txt };
  } finally {
    clearTimeout(timer);
  }
}

console.log('\n=== 老路（直接 HTTP，抖音已经关死）===');

await timeit('分享页 SSR 取 videoInfoRes', async () => {
  const r = await get(`https://www.iesdouyin.com/share/video/${ID}/`);
  const has = r.txt.includes('videoInfoRes');
  const items = r.txt.includes('item_list');
  return `${r.status} ${r.len}B  videoInfoRes=${has} item_list=${items}`;
});

await timeit('老 iteminfo 接口', async () => {
  const r = await get(`https://www.iesdouyin.com/web/api/v2/aweme/iteminfo/?item_ids=${ID}`, {
    Referer: 'https://www.douyin.com/',
  });
  return `${r.status} ${r.len}B`;
});

await timeit('aweme/detail 直连', async () => {
  const r = await get(
    `https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=${ID}`,
    { Referer: 'https://www.douyin.com/' },
  );
  return `${r.status} ${r.len}B`;
});

console.log('\n=== 新路（浏览器会话，能拿到数据）===');

const { default: puppeteer } = await import('puppeteer-core');
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'E:/deepseek/cleanframe/tmp/puppeteer-cmp',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1280, height: 900 },
});

// 浏览器内核启动本身的成本
await timeit('WebView/内核 启动', async () => {
  const p = await browser.newPage();
  await p.close();
  return 'ok';
});

const page = await browser.newPage();
await page.setUserAgent(
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
);
await page.evaluateOnNewDocument(() => {
  window.__cfT0 = performance.now();
  window.__cfHit = null;
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...r) {
    this.__cfUrl = String(u);
    return open.call(this, m, u, ...r);
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...a) {
    this.addEventListener('load', function () {
      try {
        if (!/aweme\/v1\/web\/aweme\/detail/.test(this.__cfUrl || '')) return;
        const t = this.responseText || '';
        if (t.includes('aweme_detail') && !window.__cfHit) {
          window.__cfHit = { ms: Math.round(performance.now() - window.__cfT0), len: t.length };
        }
      } catch (e) {}
    });
    return send.call(this, ...a);
  };
});

await timeit('取作品页 + JSON 到达', async () => {
  await page.evaluate(() => {
    window.__cfT0 = performance.now();
    window.__cfHit = null;
  });
  await page.goto(`https://www.douyin.com/video/${ID}`, { waitUntil: 'domcontentloaded', timeout: 40000 }).catch(() => {});
  const hit = await page
    .waitForFunction(() => window.__cfHit, { timeout: 40000, polling: 40 })
    .then(() => page.evaluate(() => window.__cfHit))
    .catch(() => null);
  return hit ? `${hit.len}B` : '未拿到';
});

/* 关键实验：页面已经载入过之后，能否直接 fetch 详情接口，跳过整个 SPA 渲染？ */
await timeit('会话内直接 fetch 详情接口', async () => {
  const r = await page.evaluate(async (id) => {
    try {
      const res = await fetch(
        `https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=${id}`,
        { credentials: 'include' },
      );
      const t = await res.text();
      return { status: res.status, len: t.length, ok: t.includes('aweme_detail') };
    } catch (e) {
      return { err: String(e).slice(0, 60) };
    }
  }, ID);
  return JSON.stringify(r);
});

await browser.close();
console.log('');
