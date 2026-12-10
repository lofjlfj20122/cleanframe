/**
 * parse-helper.mjs — 给测试用的最简解析流程（复用 web/core.mjs 的纯函数）
 * 只用于 e2e 测试，不参与 App 运行。
 */
import https from 'node:https';
import http from 'node:http';

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { headers }, resolve);
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

function text(res) {
  return new Promise((resolve) => {
    const bufs = [];
    res.on('data', (c) => bufs.push(c));
    res.on('end', () => resolve(Buffer.concat(bufs).toString('utf8')));
  });
}

async function ttwid() {
  const body = JSON.stringify({
    region: 'cn', aid: 1768, needFid: false, service: 'www.ixigua.com',
    union: true, cbUrlProtocol: 'https', migrate_info: { ticket: '', source: 'node' },
  });
  const res = await new Promise((resolve, reject) => {
    const req = https.request(
      'https://ttwid.bytedance.com/ttwid/union/register/',
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
      resolve,
    );
    req.on('error', reject);
    req.end(body);
  });
  res.resume();
  return ((res.headers['set-cookie'] || []).join(';').match(/ttwid=([^;]+)/) || [])[1] || '';
}

function getHttp(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.request(url, { headers }, resolve);
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

export async function parseViaNetwork(core, bodyText) {
  const t0 = Date.now();
  let input = '';
  try {
    input = JSON.parse(bodyText).url || '';
  } catch {
    input = bodyText;
  }

  const links = core.extractLinks(input);
  if (!links.length) throw new Error('没找到抖音或快手链接');

  const platform = core.platformOf(links[0]);

  if (platform === 'kuaishou') {
    let pageUrl = links[0];
    const r0 = await getHttp(links[0], { 'User-Agent': UA });
    r0.resume();
    if (r0.headers.location) pageUrl = new URL(r0.headers.location, links[0]).toString();

    const r1 = await getHttp(pageUrl, { 'User-Agent': UA, Referer: 'https://www.kuaishou.com/' });
    const html = await text(r1);
    const parsed = core.parseKuaishouHtml(html);
    if (!parsed.ok) throw new Error('快手页面里没有作品数据');
    const item = core.normalizeKuaishou(parsed.raw);
    if (!item.video.cleanUrl && !item.images.length) throw new Error('这个快手作品没有可下载内容');
    return { ok: true, elapsedMs: Date.now() - t0, platform: 'kuaishou', awemeId: item.awemeId, item };
  }

  const cookie = await ttwid();
  let awemeId = core.isAwemeId(input.trim()) ? input.trim() : '';

  if (!awemeId) awemeId = core.awemeIdFromUrl(links[0]);
  if (!awemeId) {
    const res = await getHttp(links[0], { 'User-Agent': UA, Cookie: `ttwid=${cookie}` });
    res.resume();
    awemeId = core.awemeIdFromUrl(res.headers.location || '');
  }
  if (!awemeId) throw new Error('没找到抖音链接或短链已失效');

  for (const kind of ['video', 'note', 'slides']) {
    const res = await getHttp(`https://www.iesdouyin.com/share/${kind}/${awemeId}/`, {
      'User-Agent': UA,
      Cookie: `ttwid=${cookie}`,
      Referer: 'https://www.douyin.com/',
    });
    const parsed = core.parseShareHtml(await text(res));
    if (parsed.ok && parsed.items.length) {
      return {
        ok: true,
        elapsedMs: Date.now() - t0,
        platform: 'douyin',
        awemeId,
        item: core.normalizeItem(parsed.items[0]),
      };
    }
  }
  throw new Error('解析失败');
}
