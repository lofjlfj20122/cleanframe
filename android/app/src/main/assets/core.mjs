/**
 * core.mjs — 解析核心（纯函数，无 DOM、无 Node API）
 * 服务端（server.mjs）与手机客户端 WebView 共用同一份逻辑。
 */

export const UA_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
export const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 分享文案里常见的短链与网页链接 */
const URL_RE = /https?:\/\/[^\s<>"'，。；、）)】]+/gi;
const BARE_RE =
  /(?:^|[\s（(])((?:v|m)\.douyin\.com|v\.kuaishou\.com|www\.kuaishou\.com)(?:\/[A-Za-z0-9_-]+)+/gi;

/** 抖音 */
const DOUYIN_HOST = /(^|\.)(douyin|iesdouyin|amemv|snssdk)\.com$/;
/** 快手（含分享短链域名） */
const KUAISHOU_HOST = /(^|\.)(kuaishou\.com|kuaishouapp\.com|gifshow\.com|chenzhongtech\.com)$/;

export function platformOf(url) {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
  if (DOUYIN_HOST.test(host)) return 'douyin';
  if (KUAISHOU_HOST.test(host)) return 'kuaishou';
  return '';
}

/** 从任意粘贴文本里挑出受支持的链接（去重、保持顺序） */
export function extractLinks(text) {
  const raw = String(text || '');
  const found = [];
  for (const m of raw.matchAll(URL_RE)) found.push(m[0]);
  for (const m of raw.matchAll(BARE_RE)) {
    // 去掉匹配到的前导空白/括号，保留完整链接
    const hit = m[0].replace(/^[\s（(]+/, '');
    found.push('https://' + hit);
  }
  const out = [];
  const seen = new Set();
  for (const u of found) {
    const clean = u.replace(/[.,;:!?，。；：！？]+$/, '');
    if (!platformOf(clean)) continue;
    const key = clean.replace(/\/+$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, 20);
}

/** 纯数字作品 id */
export function isAwemeId(s) {
  return /^\d{15,25}$/.test(String(s || '').trim());
}

/** 从重定向地址 / 分享页地址里取作品 id */
export function awemeIdFromUrl(url) {
  const s = String(url || '');
  const m =
    s.match(/\/(?:share\/)?(?:video|note|slides|image)\/(\d{8,})/) ||
    s.match(/[?&](?:modal_id|aweme_id|item_ids|vid)=(\d{8,})/) ||
    s.match(/\/video\/(\d{8,})/);
  return m ? m[1] : '';
}

/** 从分享文案直接取作品 id（有些分享文案带 id） */
export function awemeIdFromText(text) {
  const m = String(text || '').match(/\/video\/(\d{8,})/);
  return m ? m[1] : '';
}

/** 快手作品 id，形如 3xu6iaup6a99piu */
export function kuaishouIdFromUrl(url) {
  const m = String(url || '').match(/\/(?:short-video|photo|fw\/photo|f)\/([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : '';
}

/** 解析分享页里的 window._ROUTER_DATA */
export function parseShareHtml(html) {
  const text = String(html || '');
  const m = text.match(/window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*<\/script>/);
  if (!m) return { ok: false, reason: 'no-router-data', items: [] };
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return { ok: false, reason: 'bad-json', items: [] };
  }
  const loader = (data && data.loaderData) || {};
  let items = [];
  for (const key of Object.keys(loader)) {
    const page = loader[key];
    const res = page && page.videoInfoRes;
    if (res && Array.isArray(res.item_list) && res.item_list.length) {
      items = res.item_list;
      break;
    }
  }
  if (!items.length) return { ok: false, reason: 'no-item', items: [] };
  return { ok: true, items };
}

/** 从一串候选地址里挑一个（优先 https / 非 webp） */
function pickUrl(list, { prefer = [] } = {}) {
  if (!Array.isArray(list) || !list.length) return '';
  const urls = list.filter((u) => typeof u === 'string' && /^https?:\/\//.test(u));
  if (!urls.length) return '';
  for (const p of prefer) {
    const hit = urls.find((u) => u.includes(p));
    if (hit) return hit;
  }
  return urls[0];
}

/** 无水印直链：playwm -> play，并指定清晰度档位 */
export function buildPlayUrl(uri, ratio = '1080p') {
  if (!uri) return '';
  return `https://aweme.snssdk.com/aweme/v1/play/?line=0&ratio=${encodeURIComponent(ratio)}&video_id=${encodeURIComponent(uri)}`;
}

export function buildWatermarkUrl(uri, ratio = '720p') {
  if (!uri) return '';
  return `https://aweme.snssdk.com/aweme/v1/playwm/?line=0&logo_name=aweme_diversion_search&ratio=${encodeURIComponent(ratio)}&video_id=${encodeURIComponent(uri)}`;
}

/** 把接口返回的原始 item 规整成 UI 好用的结构 */
export function normalizeItem(item) {
  if (!item) return null;
  const video = item.video || {};
  const imagesArr = Array.isArray(item.images)
    ? item.images
        .map((img) => {
          // 只取无水印的 url_list；download_url_list 是带 water 水印的版本
          const list = ((img && img.url_list) || []).filter((u) => u && !/water/.test(u));
          const url = list.find((u) => /jpeg|jpg/i.test(u)) || list[0] || '';
          return { url, width: img && img.width, height: img && img.height };
        })
        .filter((x) => x.url)
    : [];

  // 图文作品的 video.play_addr.uri 里放的是背景音乐地址（mp3），不是视频，
  // 所以只能用 aweme_type / images 判断，不能看 uri 在不在。
  const awemeType = Number(item.aweme_type);
  const isImages = imagesArr.length > 0 && (awemeType === 2 || awemeType === 68 || awemeType === 150 || !/^v[0-9a-f]{8,}/i.test(String(video.play_addr && video.play_addr.uri || '')));

  const uri = isImages ? '' : (video.play_addr && video.play_addr.uri) || '';
  const wmUrl = isImages
    ? ''
    : pickUrl(video.play_addr && video.play_addr.url_list) || buildWatermarkUrl(uri);
  const cleanUrl = isImages ? '' : buildPlayUrl(uri, '1080p');

  // bit_rate 里是真实档位；短边定清晰度，竖屏 1080×1920 也算 1080P
  const rates = !isImages && Array.isArray(video.bit_rate) ? video.bit_rate : [];
  const rateUrl = (wantHighest) => {
    let best = '';
    let bestScore = wantHighest ? -1 : Infinity;
    for (const r of rates) {
      const pa = (r && r.play_addr) || {};
      const u = pickUrl(pa.url_list);
      if (!u) continue;
      // 带水印的地址不能当无水印档位
      if (u.includes('/playwm/')) continue;
      const w = Number(pa.width) || 0;
      const h = Number(pa.height) || 0;
      const score = Math.min(w, h) || w || h;
      if (wantHighest ? score > bestScore : score > 0 && score < bestScore) {
        bestScore = score;
        best = u;
      }
    }
    return best;
  };
  const hdUrl = isImages ? '' : rateUrl(true);
  const sdUrl = isImages ? '' : rateUrl(false);

  const music = (item.music && item.music.play_url && pickUrl(item.music.play_url.url_list)) || '';
  const stats = item.statistics || {};
  const cover =
    pickUrl(video.origin_cover && video.origin_cover.url_list) ||
    pickUrl(video.cover && video.cover.url_list) ||
    (imagesArr[0] && imagesArr[0].url) ||
    '';

  return {
    awemeId: String(item.aweme_id || ''),
    type: isImages ? 'images' : 'video',
    desc: String(item.desc || '').trim(),
    author: {
      nickname: (item.author && item.author.nickname) || '',
      uid: (item.author && item.author.sec_uid) || '',
      avatar: (item.author && pickUrl(item.author.avatar_thumb && item.author.avatar_thumb.url_list)) || '',
    },
    cover,
    durationSec: isImages ? 0 : Math.round(Number(video.duration || 0) / (Number(video.duration) > 1000 ? 1000 : 1)) || 0,
    width: Number((imagesArr[0] && imagesArr[0].width) || video.width) || 0,
    height: Number((imagesArr[0] && imagesArr[0].height) || video.height) || 0,
    stats: {
      digg: Number(stats.digg_count) || 0,
      comment: Number(stats.comment_count) || 0,
      share: Number(stats.share_count) || 0,
      collect: Number(stats.collect_count) || 0,
    },
    video: {
      uri,
      cleanUrl: hdUrl || cleanUrl,
      watermarkUrl: wmUrl,
      fallbackUrl: wmUrl ? wmUrl.replace('/playwm/', '/play/').replace(/ratio=\d+p/, 'ratio=1080p') : '',
      ratios: ['1080p', '720p'],
      sdUrl,
      qualityLabel: video.width && video.height ? Math.min(video.width, video.height) + 'P' : '1080P',
    },
    images: imagesArr,
    music: { url: music, title: String((item.music && item.music.title) || '') },
  };
}

/** 生成安全文件名 */
export function safeFilename(desc, awemeId, ext, index) {
  let base = String(desc || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/[#@]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (base.length > 42) base = base.slice(0, 42).trim();
  if (!base) base = 'douyin_' + (awemeId || 'video');
  if (index != null) base += `_${index + 1}`;
  if (awemeId) base += `_${awemeId}`;
  return base + (ext || '.mp4');
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  if (v < 1024 * 1024) return (v / 1024).toFixed(0) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

export function formatCount(n) {
  const v = Number(n) || 0;
  if (v >= 100000000) return (v / 100000000).toFixed(1) + '亿';
  if (v >= 10000) return (v / 10000).toFixed(1) + '万';
  return String(v);
}

/** 平台显示名 */
export function platformLabel(platform) {
  return platform === 'kuaishou' ? '快手' : '抖音';
}

/**
 * 解析快手分享页（图片/视频统一走 /fw/photo/ 页）。
 *
 * 快手页面里数据在 window.INIT_STATE 的字符串化 JSON 中，结构是
 *   photo.photoId / photo.caption / photo.mainMvUrls[] / photo.coverUrls[]
 * 这里不追求完整还原 JSON，只按字段名取需要的几项，页面小改也不容易挂。
 */
export function parseKuaishouHtml(html) {
  const text = String(html || '');
  const norm = text.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');

  const grab = (re) => {
    const m = norm.match(re);
    return m ? m[1] : '';
  };

  const photoId = grab(/"photoId"\s*:\s*"([A-Za-z0-9_-]{6,})"/) || grab(/\/(?:short-video|photo)\/([A-Za-z0-9_-]{6,})/);
  const caption = grab(/"caption"\s*:\s*"([^"]*)"/);

  // 视频地址：只信 mainMvUrls 里的 mp4，别把预览图当成视频
  const at = norm.search(/"mainMvUrls"\s*:/);
  let videos = [];
  if (at >= 0) {
    const seg = norm.slice(at, at + 8000);
    videos = [...seg.matchAll(/"url"\s*:\s*"([^"]+?\.(?:mp4|m3u8)[^"]*)"/gi)].map((m) => m[1]);
  }
  videos = [...new Set(videos)];

  // 图集：atlas.list 是相对路径，需要拼上 atlas.cdn 里的域名
  const images = [];
  const atlasKey = norm.search(/"atlas"\s*:\s*\{/);
  if (atlasKey >= 0) {
    const seg = norm.slice(atlasKey, atlasKey + 30000);
    const cdnMatch = seg.match(/"(?:cdnList|cdn)"\s*:\s*\[?\s*(?:\{\s*"cdn"\s*:\s*)?"([a-z0-9.-]+\.[a-z]{2,})"/i);
    const cdn = cdnMatch ? cdnMatch[1] : 'p2.a.yximgs.com';
    const listMatch = seg.match(/"list"\s*:\s*\[([^\]]*)\]/);
    if (listMatch) {
      for (const m of listMatch[1].matchAll(/"(\/ufile\/[^"]+\.(?:jpg|jpeg|png|webp))"/gi)) {
        images.push(`https://${cdn}${m[1]}`);
      }
    }
  }

  // 封面是对象数组，取第一个 url
  const arrayUrl = (name) => {
    const at = norm.indexOf('"' + name + '"');
    if (at < 0) return '';
    const m = norm.slice(at, at + 1200).match(/"url"\s*:\s*"(https?:[^"]+)"/);
    return m ? m[1] : '';
  };
  const cover = arrayUrl('coverUrls') || arrayUrl('webpCoverUrls') || arrayUrl('coverThumbUrls');  const userName = grab(/"userName"\s*:\s*"([^"]*)"/) || grab(/"name"\s*:\s*"([^"]*)"/);
  const avatar = grab(/"headUrl"\s*:\s*"([^"]+)"/);
  const likeCount = grab(/"likeCount"\s*:\s*"?(\d+)/);
  const viewCount = grab(/"viewCount"\s*:\s*"?(\d+)/);
  const durationMs = Number(grab(/"duration"\s*:\s*(\d+)/)) || 0;

  const photoType = grab(/"photoType"\s*:\s*"([A-Z_]+)"/);
  const isAtlas = /ATLAS|SLIDE/i.test(photoType);

  if (!photoId && !videos.length && !images.length) return { ok: false, reason: 'no-data', items: [] };

  return {
    ok: true,
    raw: {
      photoId,
      caption: caption.replace(/\\n/g, '\n'),
      videos: isAtlas ? [] : videos,
      images: isAtlas ? images : [],
      photoType,
      cover,
      userName,
      avatar,
      likeCount,
      viewCount,
      durationMs,
    },
  };
}

/** 把快手原始数据转成与抖音一致的 UI 结构 */
export function normalizeKuaishou(raw) {
  if (!raw) return null;
  const isImages = raw.images.length > 0 && raw.videos.length === 0;
  const videoUrl = raw.videos[0] || '';

  // 快手封面常是 //xxx 或相对路径，必须补成绝对地址
  let cover = raw.cover || '';
  if (cover.startsWith('//')) cover = 'https:' + cover;
  else if (cover.startsWith('/')) cover = 'https://www.kuaishou.com' + cover;

  // poster 有时是 base64 占位，不可直接用
  if (!/^https?:/.test(cover)) cover = raw.images[0] || '';

  return {
    platform: 'kuaishou',
    awemeId: raw.photoId || '',
    type: isImages ? 'images' : 'video',
    desc: (raw.caption || '').trim(),
    author: { nickname: raw.userName || '', uid: '', avatar: raw.avatar || '' },
    cover,
    durationSec: isImages ? 0 : Math.round(raw.durationMs / 1000),
    width: 0,
    height: 0,
    stats: {
      digg: Number(raw.likeCount) || 0,
      comment: 0,
      share: 0,
      collect: Number(raw.viewCount) || 0,
    },
    video: {
      uri: '',
      cleanUrl: videoUrl,
      watermarkUrl: videoUrl,
      fallbackUrl: videoUrl,
      ratios: ['1080p'],
      // 快手直链本身就带签名与时效，不能再改参数，所以只提供一档
      direct: true,
    },
    images: raw.images.map((url) => ({ url })),
    music: { url: '', title: '' },
  };
}
