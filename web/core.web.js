/* core.web.js — 浏览器端工具函数，与 core.mjs 保持同源逻辑 */
(function () {
  'use strict';

  var URL_RE = /https?:\/\/[^\s<>"'，。；、）)】]+/gi;
  var BARE_RE =
    /(?:^|[\s（(])(?:v|m)\.douyin\.com|(?:^|[\s（(])(?:v\.kuaishou\.com|www\.kuaishou\.com)(?:\/[A-Za-z0-9_-]+)+/gi;
  var DOUYIN_HOST = /(^|\.)(douyin|iesdouyin|amemv|snssdk)\.com$/;
  var KUAISHOU_HOST = /(^|\.)(kuaishou\.com|kuaishouapp\.com|gifshow\.com|chenzhongtech\.com)$/;

  function platformOf(url) {
    var host = '';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch (e) {
      return '';
    }
    if (DOUYIN_HOST.test(host)) return 'douyin';
    if (KUAISHOU_HOST.test(host)) return 'kuaishou';
    return '';
  }

  function platformLabel(p) {
    return p === 'kuaishou' ? '快手' : '抖音';
  }

  function extractLinks(text) {
    var raw = String(text || '');
    var found = [];
    var m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(raw))) found.push(m[0]);
    BARE_RE.lastIndex = 0;
    while ((m = BARE_RE.exec(raw))) found.push('https://' + m[0].replace(/^[\s（(]+/, ''));
    var out = [];
    var seen = {};
    for (var i = 0; i < found.length; i++) {
      var clean = found[i].replace(/[.,;:!?，。；：！？]+$/, '');
      if (!platformOf(clean)) continue;
      var key = clean.replace(/\/+$/, '');
      if (seen[key]) continue;
      seen[key] = 1;
      out.push(clean);
    }
    return out.slice(0, 20);
  }

  function awemeIdFromText(text) {
    var m = String(text || '').match(/\/video\/(\d{8,})/);
    return m ? m[1] : '';
  }

  function buildPlayUrl(uri, ratio) {
    if (!uri) return '';
    return (
      'https://aweme.snssdk.com/aweme/v1/play/?line=0&ratio=' +
      encodeURIComponent(ratio || '1080p') +
      '&video_id=' +
      encodeURIComponent(uri)
    );
  }

  function formatDuration(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function formatBytes(n) {
    var v = Number(n) || 0;
    if (v <= 0) return '';
    if (v < 1024 * 1024) return (v / 1024).toFixed(0) + ' KB';
    if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
    return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function formatCount(n) {
    var v = Number(n) || 0;
    if (v >= 100000000) return (v / 100000000).toFixed(1) + '亿';
    if (v >= 10000) return (v / 10000).toFixed(1) + '万';
    return String(v);
  }

  function safeFilename(desc, id, ext, index, platform) {
    var base = String(desc || '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
      .replace(/[#@]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (base.length > 42) base = base.slice(0, 42).trim();
    if (!base) base = (platform === 'kuaishou' ? 'kuaishou' : 'douyin') + '_' + (id || 'video');
    if (index != null) base += '_' + (index + 1);
    if (id) base += '_' + id;
    return base + (ext || '.mp4');
  }

  // 浏览器模式的兜底版本号。App 里以原生读到的 versionName 为准，
  // 这里只需要保持与 apk 版本大致同步即可。
  var VERSION = '1.0.0';

  window.CF = {
    VERSION: VERSION,
    appInfo: function () {
      return { version: VERSION, native: !!(window.CleanFrame && window.CleanFrame.parse) };
    },
    platformOf: platformOf,
    platformLabel: platformLabel,
    extractLinks: extractLinks,
    awemeIdFromText: awemeIdFromText,
    buildPlayUrl: buildPlayUrl,
    formatDuration: formatDuration,
    formatBytes: formatBytes,
    formatCount: formatCount,
    safeFilename: safeFilename,
  };
})();
