/**
 * ssr-recheck.mjs — 彻底重验「老快路径」还能不能用
 *
 * 老路径只要 3 次往返（~0.3s）。之前判定它失效，
 * 但可能是我把 ttwid 注册到了错误的 aid（用了 1768 西瓜，抖音网页版是 6383）。
 *
 * 这个脚本把「aid × UA × 路径形态」组合全跑一遍，逐个确认分享页里有没有作品数据。
 */
const DOUYIN_ID = '7665930064613199114';
const NOTE_ID = '7680883233307342947';

const UAS = {
  'iPhone': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  'Android': 'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Desktop': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

/** 按 aid 注册 ttwid；不同 aid 签发的 cookie 归属不同站点 */
async function registerTtwid(aid) {
  const body = {
    region: 'cn',
    aid,
    needFid: false,
    service: 'www.douyin.com',
    migrate_info: { ticket: '', source: 'node' },
    cbUrlProtocol: 'https',
    union: true,
  };
  try {
    const r = await fetch('https://ttwid.bytedance.com/ttwid/union/register/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
    const line = sc.find((x) => x && x.startsWith('ttwid=')) || '';
    const val = line.split(';')[0];
    return val; // 形如 ttwid=xxxx
  } catch (e) {
    return '';
  }
}

async function getPage(url, ua, cookie) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': ua,
        Referer: 'https://www.douyin.com/',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      signal: ctl.signal,
      redirect: 'follow',
    });
    const txt = await r.text();
    return { status: r.status, len: txt.length, txt };
  } catch (e) {
    return { status: -1, len: 0, txt: '', err: String(e).slice(0, 40) };
  } finally {
    clearTimeout(timer);
  }
}

function inspect(txt) {
  const has = (k) => txt.includes(k);
  return {
    videoInfoRes: has('videoInfoRes'),
    item_list: has('item_list'),
    noteInfoRes: has('noteInfoRes'),
    play_addr: has('play_addr'),
    router: has('_ROUTER_DATA'),
    // 新版可能把数据换了个键名，找找看
    aweme_detail: has('aweme_detail'),
    images: has('"images"'),
  };
}

console.log('\n=== 1) 按不同 aid 注册 ttwid ===');
const ttwids = {};
for (const aid of [6383, 1128, 1768, 2329]) {
  const t = await registerTtwid(aid);
  ttwids[aid] = t;
  console.log(`  aid=${String(aid).padEnd(5)} -> ${t ? t.slice(0, 46) + '…' : '注册失败'}`);
}

console.log('\n=== 2) 分享页：aid × UA ===');
const urls = [
  ['video', `https://www.iesdouyin.com/share/video/${DOUYIN_ID}/`],
  ['note', `https://www.iesdouyin.com/share/note/${NOTE_ID}/`],
];

for (const [kind, url] of urls) {
  console.log(`\n  --- ${kind} ---`);
  for (const aid of [6383, 1128, 0]) {
    const cookie = aid === 0 ? '' : ttwids[aid];
    for (const [uaName, ua] of Object.entries(UAS)) {
      const r = await getPage(url, ua, cookie);
      const info = inspect(r.txt);
      const flag = info.videoInfoRes || info.item_list || info.play_addr ? '★有数据' : '无';
      console.log(
        `    aid=${String(aid).padEnd(5)} ${uaName.padEnd(8)} ${String(r.status).padEnd(4)} ${String(r.len).padStart(6)}B  ${flag}  ${JSON.stringify(info)}`,
      );
    }
  }
}

console.log('\n=== 3) 老 iteminfo 接口（带各种 cookie）===');
for (const aid of [6383, 1128, 0]) {
  const cookie = aid === 0 ? '' : ttwids[aid];
  const url = `https://www.iesdouyin.com/web/api/v2/aweme/iteminfo/?item_ids=${DOUYIN_ID}`;
  const r = await getPage(url, UAS.iPhone, cookie);
  console.log(`  aid=${String(aid).padEnd(5)} ${r.status} ${r.len}B  ${r.len > 200 ? r.txt.slice(0, 150) : '(空)'}`);
}

console.log('');
