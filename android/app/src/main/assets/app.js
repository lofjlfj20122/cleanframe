(function () {
  'use strict';

  const CF = window.CF;
  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const THEME_KEY = 'cf.theme';
  const HISTORY_KEY = 'cf.history.v1';
  const QUERY_KEY = 'cf.lastQuery';
  // 原生链路最长 9 秒取数 + 老链路兜底，页面上限要比它宽一点；
  // 但也不能无限等，超时就把话说清楚，别让人对着转圈
  const PARSE_TIMEOUT = 18000;

  const NATIVE = !!(window.CleanFrame && window.CleanFrame.parse);
  const IS_FILE = location.protocol === 'file:';

  // App 内页面在 /<token>/index.html，接口路径必须带上这一段前缀
  const BASE = (function () {
    const p = location.pathname || '/';
    const i = p.lastIndexOf('/');
    return i >= 0 ? p.slice(0, i + 1) : '/';
  })();

  const state = { busy: false };

  const THEMES = ['system', 'light', 'dark', 'black'];

  function resolveTheme(mode) {
    if (mode !== 'system') return mode === 'black' ? 'black' : mode;
    const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    return dark ? 'dark' : 'light';
  }

  function applyTheme(mode) {
    const theme = resolveTheme(mode);
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]:not([media])');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f2f2f5' : theme === 'black' ? '#000000' : '#0d1119');
    if (window.CleanFrame && window.CleanFrame.setTheme) {
      try {
        window.CleanFrame.setTheme(theme === 'light' ? 'light' : theme === 'black' ? 'black' : 'dark');
      } catch (e) {}
    }
  }

  function setThemeMode(mode) {
    const next = THEMES.includes(mode) ? mode : 'system';
    localStorage.setItem(THEME_KEY, next);
    // 原生侧也存一份：换端口时 localStorage 会失效，这份不会
    if (NATIVE && window.CleanFrame.setTheme) {
      try {
        window.CleanFrame.setTheme(next === 'system' ? (resolveTheme('system') === 'dark' ? 'dark' : 'light') : next);
      } catch (e) {}
    }
    applyTheme(next);
    syncThemeChoices();
  }

  /** 从原生 SharedPreferences 读主题（localStorage 失效时的兜底） */
  function readNativeTheme() {
    if (!NATIVE || !window.CleanFrame.getTheme) return '';
    try {
      return window.CleanFrame.getTheme() || '';
    } catch (e) {
      return '';
    }
  }

  function syncThemeChoices() {
    const mode = localStorage.getItem(THEME_KEY) || 'system';
    document.querySelectorAll('.choice[data-mode]').forEach((b) => {
      b.setAttribute('aria-checked', String(b.dataset.mode === mode));
    });
  }

  function initTheme() {
    let saved = localStorage.getItem(THEME_KEY);
    if (!saved) {
      // localStorage 没存（origin 变了）→ 从原生兜底读
      const native = readNativeTheme();
      if (native === 'light' || native === 'dark' || native === 'black') {
        saved = native;
        try {
          localStorage.setItem(THEME_KEY, native);
        } catch (e) {}
      }
    }
    applyTheme(saved || 'system');
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if ((localStorage.getItem(THEME_KEY) || 'system') === 'system') applyTheme('system');
      });
    }
  }

  function clearAlerts() {
    $('#alerts').replaceChildren();
  }

  function alertBox(kind, html) {
    const box = el('div', 'alert ' + kind);
    box.innerHTML = html;
    $('#alerts').append(box);
    const timer = setTimeout(() => box.remove(), 6000);
    box.addEventListener('click', () => {
      clearTimeout(timer);
      box.remove();
    });
    return box;
  }

  function setHint(text, ms) {
    const node = $('#elapsed');
    node.textContent = text || '';
    if (ms) {
      setTimeout(() => {
        if (node.textContent === text) node.textContent = '';
      }, ms);
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const pending = new Map();

  window.__cfNativeParse = function (callId, json) {
    const task = pending.get(callId);
    if (!task) return;
    pending.delete(callId);
    try {
      const data = JSON.parse(json);
      if (data && data.ok) task.resolve(data);
      else task.reject(new Error((data && data.error) || '解析失败'));
    } catch (e) {
      task.reject(new Error('解析结果异常'));
    }
  };

  function parseNative(input) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('解析超时，检查下网络再试一次')), PARSE_TIMEOUT);
      try {
        const callId = window.CleanFrame.parse(input);
        pending.set(callId, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
      } catch (e) {
        clearTimeout(timer);
        reject(new Error('原生解析器不可用'));
      }
    });
  }

  async function parseRemote(input) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PARSE_TIMEOUT);
    try {
      const res = await fetch(BASE + 'api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: input }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '解析失败');
      return data;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('解析超时，检查下网络再试一次');
      if (e instanceof TypeError) throw new Error('连不上本地解析服务，请确认服务在运行');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  function parse(input) {
    return NATIVE ? parseNative(input) : parseRemote(input);
  }

  async function runParse() {
    if (state.busy) return;
    const input = $('#linkInput').value.trim();

    if (!input) {
      alertBox('error', '<b>先粘贴链接</b>：在抖音点「分享 → 复制链接」再回来粘贴。');
      $('#linkInput').focus();
      return;
    }
    if (!CF.extractLinks(input).length && !CF.awemeIdFromText(input) && !/^\d{15,25}$/.test(input)) {
      alertBox('error', '<b>没识别到抖音链接</b>：请确认链接以 v.douyin.com 或 douyin.com 开头。');
      return;
    }

    state.busy = true;
    document.body.classList.add('is-loading');
    const btn = $('#parseBtn');
    btn.disabled = true;
    btn.querySelector('.btn-label').textContent = '提取中';
    clearAlerts();
    $('#results').replaceChildren(el('div', 'skeleton'));

    // 慢的时候得让人知道在干什么，否则就是干瞪着一个转圈
    const steps = ['正在解析链接…', '正在读取作品…', '正在获取直链…'];
    let step = 0;
    const hint = $('#elapsed');
    const tick = () => {
      hint.textContent = steps[Math.min(step, steps.length - 1)];
      step += 1;
    };
    tick();
    const stepTimer = setInterval(tick, 2200);

    const t0 = performance.now();
    try {
      const data = await parse(input);
      clearInterval(stepTimer);
      renderResult(data.item);
      setHint(Math.round(performance.now() - t0) + ' ms', 6000);
      addHistory(data.item);
      localStorage.setItem(QUERY_KEY, input);
      if (NATIVE && window.CleanFrame.kvSet) {
        try {
          window.CleanFrame.kvSet(QUERY_KEY, input);
        } catch (e) {}
      }
    } catch (e) {
      clearInterval(stepTimer);
      $('#results').replaceChildren();
      alertBox('error', '<b>没提取成功</b>：' + escapeHtml(e.message));
      setHint('');
    } finally {
      clearInterval(stepTimer);
      state.busy = false;
      document.body.classList.remove('is-loading');
      btn.disabled = false;
      btn.querySelector('.btn-label').textContent = '提取';
    }
  }

  function streamUrl(url, name, inline) {
    const q = new URLSearchParams({ v: url, name: name });
    if (inline) q.set('inline', '1');
    return BASE + 'api/stream?' + q.toString();
  }

  // 必须同源中转：直连 CDN 会被 Chromium 的 ORB 拦截，表现为能看封面但播不动
  function mediaUrl(url, name) {
    if (!url) return '';
    if (IS_FILE) return url;
    return streamUrl(url, name, true);
  }

  function downloadVia(url, name) {
    if (!url) return;
    if (NATIVE) {
      window.CleanFrame.save(url, name);
      return;
    }
    const a = document.createElement('a');
    a.href = IS_FILE ? url : streamUrl(url, name);
    a.setAttribute('download', name);
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
  }

  function altUrl(url, ratio) {
    return ratio === '720p' ? url.replace('ratio=1080p', 'ratio=720p') : url;
  }

  /* 保存反馈：原生下载完会回调 __cfSaved，这里把按钮文案对回去 */

  const saveWaiters = new Map();
  let pendingBatch = null;

  function onSaved(done, failed) {
    if (pendingBatch) {
      pendingBatch.done += done;
      pendingBatch.failed += failed;
      pendingBatch.refresh();
      return;
    }
    for (const [, w] of saveWaiters) {
      w(done, failed);
      break;
    }
    saveWaiters.clear();
  }

  /** 等一次保存结果；超时也要给个交代，不能一直转 */
  function awaitSaved(timeoutMs) {
    return new Promise((resolve) => {
      const key = Symbol('save');
      let settled = false;
      const finish = (done, failed) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        saveWaiters.delete(key);
        resolve({ done, failed });
      };
      const timer = setTimeout(() => finish(0, 0), timeoutMs);
      saveWaiters.set(key, finish);
    });
  }

  /**
   * 点保存后按钮要立刻有反应，否则用户会以为没点到，反复连点。
   * 原生端下载完会回传结果，这里等到结果再换文案；浏览器里没有回调，
   * 就直接按"已提交"处理。
   */
  async function triggerSave(btn, url, name) {
    if (!url || btn.disabled) return;
    const label = btn.dataset.label || btn.textContent;
    btn.dataset.label = label;
    btn.disabled = true;
    btn.classList.add('saving');
    btn.textContent = '保存中…';
    downloadVia(url, name);

    const result = NATIVE ? await awaitSaved(120000) : { done: 1, failed: 0 };
    btn.disabled = false;
    btn.classList.remove('saving');
    if (result.failed > 0 && result.done === 0) {
      btn.textContent = '保存失败';
    } else {
      btn.classList.add('is-done');
      btn.textContent = '已保存到相册';
    }
    setTimeout(() => {
      btn.classList.remove('is-done');
      btn.textContent = label;
    }, 2200);
  }

  /**
   * 清晰度选项。原生解析器会把真实档位地址放在 video.cleanUrl / video.sdUrl，
   * 并且用 qualityLabel 标出实际分辨率；只有老链路（ratio 拼接）才需要改参数。
   */
  function qualityOptions(item) {
    const v = item.video || {};
    if (item.platform === 'kuaishou') return [];
    if (v.sdUrl && v.sdUrl !== v.cleanUrl) {
      const hd = v.qualityLabel || '1080P';
      return [
        { key: 'hd', label: '高清', url: v.cleanUrl, note: '无水印 · ' + hd },
        { key: 'sd', label: '省流量', url: v.sdUrl, note: '无水印 · 较小体积' },
      ];
    }
    return [
      { key: '1080p', label: '高清', url: v.cleanUrl, note: '无水印 · ' + (v.qualityLabel || '1080P') },
      { key: '720p', label: '省流量', url: altUrl(v.cleanUrl, '720p'), note: '无水印 · 较小体积' },
    ];
  }

  function renderResult(item) {
    if (!document.documentElement.getAttribute('data-theme')) {
      document.documentElement.setAttribute('data-theme', 'light');
    }

    const platform = item.platform || 'douyin';
    const isKuaishou = platform === 'kuaishou';
    const fileBase = item.awemeId;

    const root = el('div', 'result');
    const head = el('div', 'result-head');

    const cover = el('div', 'cover');
    if (item.cover) {
      const img = el('img');
      img.src = item.cover;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.remove());
      cover.append(img);
    }
    if (item.durationSec) cover.append(el('span', 'dur', CF.formatDuration(item.durationSec)));
    if (item.type === 'images') cover.append(el('span', 'tag', '图文'));

    const main = el('div', 'result-main');
    main.append(el('h2', 'result-title', item.desc || '（无文案）'));

    const by = el('p', 'result-by');
    if (item.author.avatar) {
      const av = el('img', 'avatar');
      av.src = item.author.avatar;
      av.alt = '';
      av.referrerPolicy = 'no-referrer';
      by.append(av);
    }
    by.append(el('span', 'name', item.author.nickname || CF.platformLabel(platform) + '用户'));
    by.append(el('span', 'platform', CF.platformLabel(platform)));
    if (item.width && item.height) {
      by.append(el('span', 'sep', '/'), el('span', null, item.width + '×' + item.height));
    }
    main.append(by);

    const meta = el('p', 'result-meta');
    meta.append(el('span', null, '赞 ' + CF.formatCount(item.stats.digg)));
    if (item.stats.comment) meta.append(el('span', null, '评论 ' + CF.formatCount(item.stats.comment)));
    if (item.stats.collect) meta.append(el('span', null, (isKuaishou ? '播放 ' : '收藏 ') + CF.formatCount(item.stats.collect)));
    main.append(meta);

    head.append(cover, main);
    root.append(head);

    const fileName = CF.safeFilename(item.desc, fileBase, item.type === 'video' ? '.mp4' : '.jpg', null, platform);
    const qualities = qualityOptions(item);
    const chosen = { q: qualities.length ? qualities[0].key : 'source' };

    const actions = el('div', 'actions');
    const saveBtn = el('button', 'btn solid grow');
    saveBtn.type = 'button';
    saveBtn.textContent = item.type === 'video' ? '保存视频' : '保存首图';
    if (item.type === 'video') {
      const player = el('video', 'player');
      player.controls = true;
      player.playsInline = true;
      player.poster = item.cover || '';
      player.src = mediaUrl(item.video.cleanUrl, fileName);
      player.setAttribute('preload', 'auto');
      // WebView 里原生全屏按钮点了没反应（没实现 onShowCustomView），
      // 藏掉它，全屏统一走下面我们自己那个按钮
      player.setAttribute('controlsList', 'nofullscreen');
      // 竖屏视频按自己的比例显示，不在 16:9 的框里留大片黑边
      const applyOrientation = (w, h) => {
        if (!w || !h) return;
        player.classList.toggle('is-portrait', h > w);
      };
      if (item.width && item.height) applyOrientation(item.width, item.height);
      player.addEventListener('loadedmetadata', () => {
        applyOrientation(player.videoWidth, player.videoHeight);
      });
      root.append(player);
      try {
        player.load();
      } catch (e) {}

      // 双击 / 点全屏按钮进沉浸式播放
      player.addEventListener('dblclick', () => openPlayer(player, item.desc || '视频'));

      const controls = el('div', 'controls');
      const qualityNote = el('span', 'controls-note');

      if (!qualities.length) {
        // 快手直链带签名与时效，不能再改参数，只提供原始清晰度
        qualityNote.textContent = '无水印 · 原始清晰度';
        controls.append(qualityNote);
      } else {
        const seg = el('div', 'seg');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', '清晰度');
        const sync = () => {
          const cur = qualities.find((o) => o.key === chosen.q) || qualities[0];
          qualityNote.textContent = cur.note;
          seg.querySelectorAll('button').forEach((x) =>
            x.setAttribute('aria-pressed', String(x.dataset.q === cur.key)),
          );
        };
        qualities.forEach((opt) => {
          const b = el('button', null, opt.label);
          b.type = 'button';
          b.dataset.q = opt.key;
          b.addEventListener('click', () => {
            chosen.q = opt.key;
            player.src = mediaUrl(opt.url, fileName);
            sync();
          });
          seg.append(b);
        });
        sync();
        controls.append(seg, qualityNote);
      }

      const fullBtn = el('button', 'btn btn-full');
      fullBtn.type = 'button';
      fullBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg><span>全屏</span>';
      fullBtn.addEventListener('click', () => openPlayer(player, item.desc || '视频'));
      controls.append(fullBtn);

      root.append(controls);

      const pickUrl = () => (qualities.find((o) => o.key === chosen.q) || { url: item.video.cleanUrl }).url;
      saveBtn.addEventListener('click', () => triggerSave(saveBtn, pickUrl(), fileName));
    } else {
      const gallery = el('div', 'gallery');
      item.images.slice(0, 12).forEach((img, i) => {
        const tile = el('button', 'tile');
        tile.type = 'button';
        tile.setAttribute('aria-label', '查看第 ' + (i + 1) + ' 张');
        const pic = el('img');
        pic.src = img.url;
        pic.alt = '';
        pic.loading = 'lazy';
        pic.referrerPolicy = 'no-referrer';
        pic.addEventListener('error', () => pic.classList.add('broken'));
        tile.append(pic, el('span', 'idx', String(i + 1)));
        tile.addEventListener('click', () => openViewer(item, i, platform, tile));
        gallery.append(tile);
      });
      root.append(gallery);

      const tip = el('p', 'gallery-tip', '点任意一张放大看，左右滑动切换');
      root.append(tip);

      // 只有一张图时主按钮就是"保存这一张"；多张时由下面的批量逻辑接管，
      // 否则同一个按钮会挂两个处理器，点一下同时触发单张与批量
      if (item.images.length === 1) {
        saveBtn.textContent = '保存图片';
        saveBtn.addEventListener('click', () => {
          triggerSave(saveBtn, item.images[0].url, CF.safeFilename(item.desc, fileBase, '.jpg', 0, platform));
        });
      }
    }

    const openBtn = el('button', 'btn');
    openBtn.type = 'button';
    openBtn.textContent = '去' + CF.platformLabel(platform) + '看';
    openBtn.addEventListener('click', () => openInApp(platform, item.awemeId));

    const copyBtn = el('button', 'btn');
    copyBtn.type = 'button';
    copyBtn.textContent = '复制直链';
    copyBtn.addEventListener('click', async () => {
      const link = item.type === 'video' ? item.video.cleanUrl : item.images[0] && item.images[0].url;
      await copyText(link || '');
      copyBtn.textContent = '已复制';
      setTimeout(() => (copyBtn.textContent = '复制直链'), 1500);
    });

    // 图片作品：主按钮直接整组保存，省得一张张点
    if (item.type === 'images' && item.images.length > 1) {
      saveBtn.textContent = '保存全部 ' + item.images.length + ' 张';
      saveBtn.addEventListener('click', () => downloadAll(item, saveBtn, platform));
    }

    actions.append(saveBtn, openBtn, copyBtn);
    root.append(actions);

    $('#results').replaceChildren(root);
  }

  /**
   * 一批图片连着交给下载器。逐张排队，中间留一点间隔，
   * 否则系统下载器会同时起十几个任务，通知栏刷屏也更容易被限速。
   * 进度按"真正下载完的张数"算，不是按下发的张数算。
   */
  async function downloadAll(item, btn, platform) {
    if (btn.disabled) return;
    const label = btn.textContent;
    const total = item.images.length;

    btn.disabled = true;
    btn.classList.add('saving');
    pendingBatch = {
      done: 0,
      failed: 0,
      refresh() {
        btn.textContent = '已保存 ' + this.done + ' / ' + total;
      },
    };
    btn.textContent = '保存 0 / ' + total;

    for (let i = 0; i < total; i += 1) {
      downloadVia(item.images[i].url, CF.safeFilename(item.desc, item.awemeId, '.jpg', i, platform));
      // 给下载器一点喘息，且让用户看到进度在动
      await new Promise((r) => setTimeout(r, 380));
    }

    // 下发完了，等剩下的真正落地
    const stall = NATIVE ? 45000 : 600;
    const startedAt = Date.now();
    let lastDone = -1;
    while (pendingBatch && pendingBatch.done + pendingBatch.failed < total && Date.now() - startedAt < stall) {
      await new Promise((r) => setTimeout(r, 400));
      if (pendingBatch.done === lastDone && Date.now() - startedAt > 12000) break;
      lastDone = pendingBatch.done;
    }

    const ok = pendingBatch ? pendingBatch.done : total;
    const bad = pendingBatch ? pendingBatch.failed : 0;
    pendingBatch = null;

    btn.classList.remove('saving');
    if (bad > 0 && ok === 0) {
      btn.textContent = '保存失败';
    } else {
      btn.classList.add('is-done');
      btn.textContent = '已保存 ' + ok + ' 张';
    }
    setTimeout(() => {
      btn.disabled = false;
      btn.classList.remove('is-done');
      btn.textContent = label;
    }, 2400);
  }

  function openInApp(platform, id) {
    const isKs = platform === 'kuaishou';
    const scheme = isKs ? 'kwai://work/' + id : 'snssdk1128://aweme/detail/' + id;
    const web = isKs
      ? 'https://www.kuaishou.com/short-video/' + id
      : 'https://www.douyin.com/video/' + id;

    if (!/Android/i.test(navigator.userAgent)) {
      window.open(web, '_blank', 'noopener');
      return;
    }
    if (NATIVE) {
      window.CleanFrame.openUrl(scheme);
      return;
    }
    const start = Date.now();
    location.href = scheme;
    setTimeout(() => {
      if (Date.now() - start < 2200 && document.visibilityState === 'visible') {
        window.open(web, '_blank', 'noopener');
      }
    }, 900);
  }

  function openInDouyin(awemeId) {
    const scheme = 'snssdk1128://aweme/detail/' + awemeId;
    const web = 'https://www.douyin.com/video/' + awemeId;

    if (!/Android/i.test(navigator.userAgent)) {
      window.open(web, '_blank', 'noopener');
      return;
    }
    if (NATIVE) {
      window.CleanFrame.openUrl(scheme);
      return;
    }
    const start = Date.now();
    location.href = scheme;
    setTimeout(() => {
      if (Date.now() - start < 2200 && document.visibilityState === 'visible') {
        window.open(web, '_blank', 'noopener');
      }
    }, 900);
  }

  async function copyText(text) {
    if (NATIVE && window.CleanFrame.copyText) {
      window.CleanFrame.copyText(text);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch (_) {}
      ta.remove();
    }
  }

  function loadHistory() {
    try {
      let raw = localStorage.getItem(HISTORY_KEY);
      // localStorage 空（换 origin 了）→ 从原生兜底读
      if (!raw && NATIVE && window.CleanFrame.kvGet) {
        try {
          raw = window.CleanFrame.kvGet(HISTORY_KEY) || null;
          if (raw) localStorage.setItem(HISTORY_KEY, raw);
        } catch (e) {}
      }
      const list = JSON.parse(raw || '[]');
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function saveHistory(list) {
    const raw = JSON.stringify(list.slice(0, 8));
    localStorage.setItem(HISTORY_KEY, raw);
    if (NATIVE && window.CleanFrame.kvSet) {
      try {
        window.CleanFrame.kvSet(HISTORY_KEY, raw);
      } catch (e) {}
    }
  }

  function addHistory(item) {
    const list = loadHistory().filter((x) => x.id !== item.awemeId);
    if (item.cover) {
      list.unshift({
        id: item.awemeId,
        desc: item.desc || '（无文案）',
        cover: item.cover,
        at: Date.now(),
      });
    }
    saveHistory(list);
    renderHistory();
  }

  function timeAgo(ts) {
    const d = Date.now() - ts;
    if (d < 60000) return '刚刚';
    if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
    if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
    return Math.floor(d / 86400000) + ' 天前';
  }

  function renderHistory() {
    const list = loadHistory();
    const wrap = $('#history');
    const ul = $('#historyList');
    if (!list.length) {
      wrap.hidden = true;
      ul.replaceChildren();
      return;
    }
    wrap.hidden = false;
    ul.replaceChildren(
      ...list.map((h) => {
        const li = el('li', 'row');
        if (h.cover) {
          const img = el('img', 'row-thumb');
          img.src = h.cover;
          img.alt = '';
          img.referrerPolicy = 'no-referrer';
          li.append(img);
        }
        const main = el('div', 'row-main');
        main.append(el('span', 'row-title', h.desc), el('span', 'row-sub', timeAgo(h.at)));
        li.append(main);
        li.addEventListener('click', () => {
          $('#linkInput').value = 'https://www.douyin.com/video/' + h.id;
          window.scrollTo({ top: 0, behavior: 'smooth' });
          runParse();
        });
        return li;
      }),
    );
  }

  function readClipboard() {
    if (NATIVE && window.CleanFrame.readClipboard) return window.CleanFrame.readClipboard() || '';
    return null;
  }

  async function pasteFromClipboard() {
    try {
      let text = readClipboard();
      if (text == null) text = await navigator.clipboard.readText();
      if (!text) throw new Error('empty');
      if (!CF.extractLinks(text).length) {
        alertBox('error', '剪贴板里没有抖音链接，先去抖音「分享 → 复制链接」。');
        return;
      }
      $('#linkInput').value = text.trim();
      runParse();
    } catch (e) {
      alertBox('info', '读取不到剪贴板：长按输入框 → 粘贴，一样能提取。');
      $('#linkInput').focus();
    }
  }

  function promptClipboardHint() {
    if (!NATIVE) return;
    if (!loadPrefs().autoPaste) return;
    setTimeout(() => {
      if ($('#linkInput').value.trim()) return;
      let text = '';
      try {
        text = readClipboard();
      } catch (e) {
        return;
      }
      if (!CF.extractLinks(text).length) return;
      const box = alertBox('ok', '<b>剪贴板里有抖音链接</b>，点这里直接提取 →');
      box.style.cursor = 'pointer';
      box.addEventListener('click', () => {
        $('#linkInput').value = text.trim();
        box.remove();
        runParse();
      });
    }, 420);
  }

  function openSheet(sheet) {
    sheet.hidden = false;
  }

  function closeSheet(sheet) {
    sheet.hidden = true;
  }

  function bindSheet(sheet) {
    sheet.addEventListener('click', (e) => {
      if (e.target === sheet) closeSheet(sheet);
    });
  }

  /* ---------- 图片全屏预览 ---------- */

  const viewer = {
    list: [],
    index: 0,
    item: null,
    platform: 'douyin',
    base: '',
    origin: null,
    animating: false,
    chrome: true,
    nodes: [],
  };

  /** 当前这张图自己的变换；切图时归零 */
  const xf = { scale: 1, x: 0, y: 0 };

  const MIN_SCALE = 1;
  const MAX_SCALE = 4;
  const ZOOM_STEP = 2.5;
  const ZOOM_DUR = 240;
  const TAP_SLOP = 10;
  const DOUBLE_TAP_MS = 300;

  function stageBox() {
    const s = $('#viewerStage');
    const r = s.getBoundingClientRect();
    return {
      w: s.clientWidth || 1,
      h: s.clientHeight || 1,
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
    };
  }

  function activeImg() {
    return viewer.nodes[viewer.index] || null;
  }

  /** object-fit: contain 之后，图片在舞台上实际占的尺寸 */
  function fitted(img) {
    const box = stageBox();
    const iw = (img && img.naturalWidth) || box.w;
    const ih = (img && img.naturalHeight) || box.h;
    const k = Math.min(box.w / iw, box.h / ih);
    return { w: iw * k, h: ih * k, box };
  }

  /** 当前缩放下能平移多远；超出这个范围就该回弹 */
  function bounds(img, scale) {
    const f = fitted(img);
    return {
      x: Math.max(0, (f.w * scale - f.box.w) / 2),
      y: Math.max(0, (f.h * scale - f.box.h) / 2),
    };
  }

  /** 越界的部分只跟手 28%：拉得动，但明显拉不出去，抬手弹回 */
  function rubber(v, limit) {
    const a = Math.abs(v);
    if (a <= limit) return v;
    return (v < 0 ? -1 : 1) * (limit + (a - limit) * 0.28);
  }

  function paint(animate) {
    const img = activeImg();
    if (!img) return;
    img.style.transition = animate ? 'transform ' + ZOOM_DUR + 'ms cubic-bezier(0.2, 0, 0, 1)' : 'none';
    img.style.transform = 'translate3d(' + xf.x + 'px, ' + xf.y + 'px, 0) scale(' + xf.scale + ')';
  }

  function resetXf(animate) {
    xf.scale = 1;
    xf.x = 0;
    xf.y = 0;
    paint(animate);
  }

  /** 缩放收尾：小于 1 回到 1，超过上限收到上限，其余平移到边内 */
  function settleXf(animate) {
    const img = activeImg();
    if (!img) return;
    if (xf.scale <= 1.02) {
      resetXf(animate !== false);
      return;
    }
    if (xf.scale > MAX_SCALE) xf.scale = MAX_SCALE;
    const b = bounds(img, xf.scale);
    xf.x = Math.max(-b.x, Math.min(b.x, xf.x));
    xf.y = Math.max(-b.y, Math.min(b.y, xf.y));
    paint(animate !== false);
  }

  /** 以 (cx, cy) 为锚点缩放：手指底下那块内容不动，才不像在瞎放大 */
  function zoomTo(target, cx, cy) {
    const img = activeImg();
    if (!img) return;
    const box = stageBox();
    const p = cx - box.cx;
    const q = cy - box.cy;
    const k = target / xf.scale;
    xf.x = p - (p - xf.x) * k;
    xf.y = q - (q - xf.y) * k;
    xf.scale = target;
    settleXf(true);
  }

  function toggleZoom(cx, cy) {
    if (xf.scale > 1.02) resetXf(true);
    else zoomTo(ZOOM_STEP, cx, cy);
  }

  /** 轻点隐藏界面控件，再点回来：和系统相册一致 */
  function setChrome(on) {
    viewer.chrome = on;
    $('#viewer').classList.toggle('chrome-off', !on);
  }

  /** 预取相邻图片，滑动时不白屏 */
  function preloadNeighbors(index) {
    const total = viewer.list.length;
    if (total < 2) return;
    for (const d of [-1, 1]) {
      const n = (index + d + total) % total;
      const img = new Image();
      img.src = viewer.list[n].url;
    }
  }

  function buildSlides() {
    const track = $('#viewerTrack');
    viewer.nodes = viewer.list.map((img, i) => {
      const slide = el('div', 'viewer-slide');
      const pic = el('img', 'viewer-img');
      pic.src = img.url;
      pic.alt = '第 ' + (i + 1) + ' 张';
      pic.draggable = false;
      pic.addEventListener('load', () => pic.classList.add('is-loaded'));
      pic.addEventListener('error', () => pic.classList.add('is-loaded'));
      slide.append(pic);
      return pic;
    });
    track.replaceChildren(...viewer.nodes.map((pic) => pic.parentNode));
  }

  function applyTrack(offsetPx, animate) {
    const track = $('#viewerTrack');
    track.style.transition = animate ? 'transform 0.28s cubic-bezier(0.2, 0, 0, 1)' : 'none';
    track.style.transform = 'translate3d(calc(' + -viewer.index * 100 + '% + ' + offsetPx + 'px), 0, 0)';
  }

  function syncViewerLabels() {
    const total = viewer.list.length;
    $('#viewerCount').textContent = total > 1 ? viewer.index + 1 + ' / ' + total : '';
    $('#viewerSave').textContent = total > 1 ? '保存这张' : '保存图片';
  }

  function openViewer(item, index, platform, sourceEl) {
    viewer.list = item.images;
    viewer.index = index;
    viewer.item = item;
    viewer.platform = platform;
    viewer.base = item.awemeId;
    viewer.origin = sourceEl ? sourceEl.getBoundingClientRect() : null;

    const root = $('#viewer');
    const stage = $('#viewerStage');
    root.hidden = false;
    root.classList.remove('is-open', 'is-closing');
    root.classList.add('is-opening');
    root.style.backgroundColor = '';
    document.body.style.overflow = 'hidden';
    setChrome(true);

    buildSlides();
    resetXf(false);
    applyTrack(0, false);
    syncViewerLabels();
    preloadNeighbors(index);

    // 从缩略图那块地方长出来，位置和大小都对得上，才不会"凭空弹出"
    if (viewer.origin) {
      const r = viewer.origin;
      const dx = r.left + r.width / 2 - window.innerWidth / 2;
      const dy = r.top + r.height / 2 - window.innerHeight / 2;
      const scale = Math.min(0.92, Math.max(0.35, r.width / window.innerWidth));
      stage.style.transformOrigin = 'center center';
      stage.style.transform = 'translate(' + dx + 'px, ' + dy + 'px) scale(' + scale + ')';
      stage.style.opacity = '0.4';
    } else {
      stage.style.transform = 'scale(0.94)';
      stage.style.opacity = '0';
    }

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        stage.style.transform = 'translate(0, 0) scale(1)';
        stage.style.opacity = '1';
        root.classList.remove('is-opening');
        root.classList.add('is-open');
      });
    });
  }

  function stepViewer(delta, animate = true) {
    const total = viewer.list.length;
    if (total < 2 || viewer.animating) return;
    const next = viewer.index + delta;
    if (next < 0 || next >= total) {
      // 到头了：回弹一下，不循环，符合相册习惯
      applyTrack(0, true);
      return;
    }
    viewer.index = next;
    resetXf(false);
    applyTrack(0, animate);
    syncViewerLabels();
    preloadNeighbors(viewer.index);
  }

  function closeViewer() {
    const root = $('#viewer');
    if (root.hidden || viewer.animating) return;
    resetXf(false);
    viewer.animating = true;

    const stage = $('#viewerStage');
    stage.style.transition = '';
    stage.style.transformOrigin = 'center center';
    root.classList.remove('is-open');
    root.classList.add('is-closing');

    // 与打开对称：缩回缩略图位置，背景同步淡出，不额外加透明度跳变
    if (viewer.origin) {
      const r = viewer.origin;
      const dx = r.left + r.width / 2 - window.innerWidth / 2;
      const dy = r.top + r.height / 2 - window.innerHeight / 2;
      const scale = Math.min(0.92, Math.max(0.35, r.width / window.innerWidth));
      stage.style.transform = 'translate(' + dx + 'px, ' + dy + 'px) scale(' + scale + ')';
    } else {
      stage.style.transform = 'scale(0.9)';
    }
    stage.style.opacity = '0';

    setTimeout(() => {
      root.hidden = true;
      root.classList.remove('is-closing');
      root.style.backgroundColor = '';
      stage.style.transform = '';
      stage.style.opacity = '';
      stage.style.transformOrigin = '';
      $('#viewerTrack').replaceChildren();
      viewer.nodes = [];
      document.body.style.overflow = '';
      viewer.animating = false;
    }, 260);
  }

  /**
   * 预览手势。一次只跑一种模式：
   *   ''        还没定，等移动超过阈值再判
   *   pan       已放大，拖的是图片
   *   swipe     未放大，横向翻页
   *   dismiss   未放大，下滑收起
   *   pinch     双指缩放
   * 轻点是唯一没有位移的分支：判双击缩放，否则延时后切换界面控件。
   */
  function bindViewerGestures() {
    const stage = $('#viewerStage');
    const root = $('#viewer');

    const pointers = new Map();
    let mode = '';
    let from = null; // 手势起点，含起手时的变换快照
    let prev = null; // 上一个移动点，用来算速度
    let traveled = 0;
    let velocity = 0;
    let pinchBase = null;
    let tapTimer = 0;
    let lastTap = { t: 0, x: 0, y: 0 };

    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const nowOf = (e) => (typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : performance.now());

    function beginPinch() {
      const [a, b] = [...pointers.values()];
      const m = mid(a, b);
      const box = stageBox();
      pinchBase = {
        d: dist(a, b) || 1,
        mx: m.x - box.cx,
        my: m.y - box.cy,
        scale: xf.scale,
        x: xf.x,
        y: xf.y,
      };
      mode = 'pinch';
    }

    function beginDrag(p, t) {
      from = { x: p.x, y: p.y, t: t, xf: { x: xf.x, y: xf.y, scale: xf.scale } };
      prev = { x: p.x, y: p.y, t: t };
      mode = '';
      traveled = 0;
      velocity = 0;
    }

    stage.addEventListener(
      'pointerdown',
      (e) => {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (viewer.animating) return;

        if (pointers.size === 2) {
          beginPinch();
          return;
        }
        if (pointers.size > 2) return;

        beginDrag({ x: e.clientX, y: e.clientY }, nowOf(e));
        try {
          stage.setPointerCapture(e.pointerId);
        } catch (err) {}
      },
      { passive: true },
    );

    stage.addEventListener(
      'pointermove',
      (e) => {
        if (!pointers.has(e.pointerId)) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (viewer.animating) return;

        if (mode === 'pinch' && pinchBase && pointers.size >= 2) {
          const [a, b] = [...pointers.values()];
          const m = mid(a, b);
          const box = stageBox();
          const ratio = dist(a, b) / pinchBase.d;
          let next = pinchBase.scale * ratio;
          // 缩过 1 或者撑过上限都只给一点余量，抬手弹回
          if (next < MIN_SCALE) next = MIN_SCALE - (MIN_SCALE - next) * 0.45;
          if (next > MAX_SCALE) next = MAX_SCALE + (next - MAX_SCALE) * 0.3;
          const k = next / pinchBase.scale;
          const lim = bounds(activeImg(), Math.max(next, MIN_SCALE));
          xf.scale = next;
          xf.x = rubber(m.x - box.cx - (pinchBase.mx - pinchBase.x) * k, lim.x);
          xf.y = rubber(m.y - box.cy - (pinchBase.my - pinchBase.y) * k, lim.y);
          paint(false);
          return;
        }

        if (!from) return;
        const dx = e.clientX - from.x;
        const dy = e.clientY - from.y;
        traveled = Math.max(traveled, Math.hypot(dx, dy));

        const t = nowOf(e);
        const dt = t - prev.t;
        if (dt > 0) velocity = (e.clientX - prev.x) / dt;
        prev = { x: e.clientX, y: e.clientY, t: t };

        if (!mode) {
          if (Math.hypot(dx, dy) <= 6) return;
          if (from.xf.scale > 1.02) mode = 'pan';
          else mode = Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'dismiss';
        }

        if (mode === 'pan') {
          const lim = bounds(activeImg(), xf.scale);
          xf.x = rubber(from.xf.x + dx, lim.x);
          xf.y = rubber(from.xf.y + dy, lim.y);
          paint(false);
          return;
        }

        if (mode === 'swipe') {
          const atEdge = (viewer.index === 0 && dx > 0) || (viewer.index === viewer.list.length - 1 && dx < 0);
          applyTrack(atEdge ? dx * 0.34 : dx, false);
          return;
        }

        if (mode === 'dismiss') {
          // 只认下拉；往上推没意义，别让图片乱跑
          const down = Math.max(0, dy);
          const p = Math.min(1, down / (stageBox().h * 0.8));
          stage.style.transition = 'none';
          stage.style.transform = 'translate3d(0, ' + down + 'px, 0) scale(' + (1 - p * 0.22) + ')';
          root.style.backgroundColor = 'rgba(0, 0, 0, ' + (1 - p * 0.9) + ')';
        }
      },
      { passive: true },
    );

    function settleFromDismiss(keep) {
      if (keep) {
        closeViewer();
        return;
      }
      stage.style.transition = 'transform ' + ZOOM_DUR + 'ms cubic-bezier(0.2, 0, 0, 1)';
      stage.style.transform = '';
      root.style.backgroundColor = '';
    }

    function finish(e, cancelled) {
      if (e && e.pointerId != null) pointers.delete(e.pointerId);

      // 双指松开一根：剩下那根接着当单指拖，不跳位
      if (pinchBase) {
        if (pointers.size === 1) {
          const p = [...pointers.values()][0];
          pinchBase = null;
          settleXf(true);
          beginDrag(p, performance.now());
          mode = xf.scale > 1.02 ? 'pan' : '';
          return;
        }
        if (pointers.size > 1) return;
        pinchBase = null;
        settleXf(true);
        mode = '';
        from = null;
        return;
      }

      if (pointers.size > 0) return;
      if (!from) return;

      const dx = (e && typeof e.clientX === 'number' ? e.clientX : from.x) - from.x;
      const dy = (e && typeof e.clientY === 'number' ? e.clientY : from.y) - from.y;

      if (mode === 'pan') {
        settleXf(true);
      } else if (mode === 'swipe') {
        if (cancelled) {
          applyTrack(0, true);
        } else {
          const threshold = Math.max(44, window.innerWidth * 0.14);
          if (dx <= -threshold || velocity < -0.45) stepViewer(1);
          else if (dx >= threshold || velocity > 0.45) stepViewer(-1);
          else applyTrack(0, true);
        }
      } else if (mode === 'dismiss') {
        settleFromDismiss(!cancelled && (dy > Math.min(120, stageBox().h * 0.18) || velocity > 0.55));
      } else if (!cancelled && traveled < TAP_SLOP) {
        const t = nowOf(e);
        const isDouble = t - lastTap.t < DOUBLE_TAP_MS && Math.hypot(from.x - lastTap.x, from.y - lastTap.y) < 48;
        if (isDouble) {
          // 第二下才算数：取消第一下排队的控件切换，直接缩放
          clearTimeout(tapTimer);
          lastTap = { t: 0, x: 0, y: 0 };
          toggleZoom(from.x, from.y);
        } else {
          lastTap = { t: t, x: from.x, y: from.y };
          clearTimeout(tapTimer);
          tapTimer = setTimeout(() => setChrome(!viewer.chrome), DOUBLE_TAP_MS);
        }
      }

      mode = '';
      from = null;
      velocity = 0;
      traveled = 0;
    }

    stage.addEventListener('pointerup', (e) => finish(e, false), { passive: true });
    stage.addEventListener('pointercancel', (e) => finish(e, true), { passive: true });

    $('#viewerClose').addEventListener('click', closeViewer);

    document.addEventListener('keydown', (e) => {
      if (root.hidden) return;
      if (e.key === 'Escape') closeViewer();
      else if (e.key === 'ArrowLeft') stepViewer(-1);
      else if (e.key === 'ArrowRight') stepViewer(1);
    });
  }

  /* ---------- 全屏播放器 ---------- */

  let fullPlayer = null;
  /** 记住视频原来在哪儿：{ parent, next }，退出全屏时按原样插回去 */
  let playerHome = null;

  /**
   * 打开全屏播放。
   *
   * 这里是把卡片里那个 <video> **移动** 到全屏容器，而不是新建一个。
   * 早期版本走的是"新建 + v.src = src + v.play()"，结果进度、暂停状态、
   * 已选清晰度全部丢失，点全屏等于从头再放一遍 —— 这就是当时反馈的 bug。
   *
   * 移动 DOM 节点时浏览器的播放状态是保留的，所以不需要任何同步逻辑。
   */
  function openPlayer(videoEl, title) {
    if (!videoEl || fullPlayer) return;
    const root = $('#playerFull');
    const body = $('#playerBody');

    $('#playerTitle').textContent = title || '';
    // 必须先量位置，再搬走，否则拿到的是搬走后的零尺寸
    const r = videoEl.getBoundingClientRect();
    playerHome = { parent: videoEl.parentNode, next: videoEl.nextSibling };

    body.append(videoEl);
    fullPlayer = videoEl;

    root.hidden = false;
    document.body.style.overflow = 'hidden';

    // 从卡片里那块视频的位置和尺寸长出来
    const dx = r.left + r.width / 2 - window.innerWidth / 2;
    const dy = r.top + r.height / 2 - window.innerHeight / 2;
    const sx = Math.max(0.3, r.width / window.innerWidth);
    const sy = Math.max(0.3, r.height / Math.max(1, window.innerHeight - 120));
    body.style.transition = 'none';
    body.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
    body.style.opacity = '0.5';

    requestAnimationFrame(() => {
      body.style.transition = 'transform 0.28s cubic-bezier(0.2, 0, 0, 1), opacity 0.28s ease';
      requestAnimationFrame(() => {
        body.style.transform = 'translate(0, 0) scale(1)';
        body.style.opacity = '1';
        root.classList.add('is-open');
      });
    });
  }

  function closePlayer() {
    const root = $('#playerFull');
    if (root.hidden) return;
    const body = $('#playerBody');
    root.classList.remove('is-open');

    const v = fullPlayer;
    const home = playerHome;
    const r = v ? v.getBoundingClientRect() : null;

    // 缩回卡片所在的位置
    if (r) {
      const dx = r.left + r.width / 2 - window.innerWidth / 2;
      const dy = r.top + r.height / 2 - window.innerHeight / 2;
      const sx = Math.max(0.3, r.width / window.innerWidth);
      const sy = Math.max(0.3, r.height / Math.max(1, window.innerHeight - 120));
      body.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
      body.style.opacity = '0.4';
    }

    setTimeout(() => {
      root.hidden = true;
      body.style.transition = '';
      body.style.transform = '';
      body.style.opacity = '';
      document.body.style.overflow = '';

      // 搬回原位：播放状态和进度自然延续，不用手动同步
      if (v && home && home.parent && home.parent.isConnected) {
        home.parent.insertBefore(v, home.next);
      } else if (v) {
        // 列表已经重新渲染了，原位置没了，别让它后台继续响
        v.pause();
      }
      fullPlayer = null;
      playerHome = null;
    }, 240);
  }

  function bindPlayer() {
    $('#playerClose').addEventListener('click', closePlayer);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#playerFull').hidden) closePlayer();
    });
  }

  /* ---------- 使用偏好 ---------- */

  const PREF_KEY = 'cf.prefs.v1';

  /**
   * 设置持久化。
   *
   * localStorage 按 origin 隔离，本地服务端口一变就全丢。
   * 所以除了 localStorage 之外，原生侧（SharedPreferences）也存一份：
   * 启动时从原生读回来补进 localStorage，写入时两边都写。
   */
  function readNativePrefs() {
    if (!NATIVE || !window.CleanFrame.getPrefs) return null;
    try {
      const raw = window.CleanFrame.getPrefs();
      if (!raw || raw === '{}') return null;
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function writeNativePrefs(obj) {
    if (!NATIVE || !window.CleanFrame.setPrefs) return;
    try {
      window.CleanFrame.setPrefs(JSON.stringify(obj));
    } catch (e) {}
  }

  function loadPrefs() {
    try {
      const local = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      // 原生那份是兜底：localStorage 空（换了 origin）时用它补回来
      const hasLocal = Object.keys(local).length > 0;
      const p = hasLocal ? local : readNativePrefs() || {};
      return { autoPaste: p.autoPaste !== false, confirmDel: p.confirmDel !== false };
    } catch (e) {
      return { autoPaste: true, confirmDel: true };
    }
  }

  function savePrefs(p) {
    localStorage.setItem(PREF_KEY, JSON.stringify(p));
    writeNativePrefs(p);
  }

  function syncPrefsUI() {
    const p = loadPrefs();
    const ap = $('#autoPasteBtn');
    const cd = $('#confirmDelBtn');
    if (ap) ap.setAttribute('aria-checked', String(p.autoPaste));
    if (cd) cd.setAttribute('aria-checked', String(p.confirmDel));
    const count = $('#historyCount');
    if (count) {
      const n = loadHistory().length;
      count.textContent = n ? '共 ' + n + ' 条' : '暂无记录';
    }
  }

  /**
   * 页内确认框。系统 confirm() 在 WebView 里样式不可控、还会打断手势，
   * 这里自己画一个，按钮顺序与 Android 一致（取消在左）。
   * cancel 传 null 就变成只有一个按钮的提示框。
   */
  function confirmDialog({ title, body, ok = '确定', cancel = '取消', danger = false }) {
    return new Promise((resolve) => {
      const layer = el('div', 'dialog-layer');
      const box = el('div', 'dialog');
      box.setAttribute('role', 'alertdialog');
      box.setAttribute('aria-modal', 'true');
      box.append(el('h3', 'dialog-title', title));
      if (body) box.append(el('p', 'dialog-body', body));

      const acts = el('div', 'dialog-acts');
      if (cancel) {
        const no = el('button', 'dialog-btn', cancel);
        no.type = 'button';
        no.addEventListener('click', () => done(false));
        acts.append(no);
      }
      const yes = el('button', 'dialog-btn' + (danger ? ' danger' : ' primary'), ok);
      yes.type = 'button';
      acts.append(yes);
      box.append(acts);
      layer.append(box);
      document.body.append(layer);

      const done = (value) => {
        layer.classList.add('is-closing');
        document.removeEventListener('keydown', onKey, true);
        setTimeout(() => {
          layer.remove();
          resolve(value);
        }, 160);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          done(false);
        }
      };

      yes.addEventListener('click', () => done(true));
      layer.addEventListener('click', (e) => {
        if (e.target === layer) done(false);
      });
      document.addEventListener('keydown', onKey, true);
      requestAnimationFrame(() => layer.classList.add('is-open'));
      yes.focus();
    });
  }

  /* ---------- 关于 / 检查更新 ---------- */

  const REPO_SLUG = 'lofjlfj20122/cleanframe';
  const REPO_URL = 'https://github.com/' + REPO_SLUG;
  const REPO_RELEASES = REPO_URL + '/releases';

  /**
   * 取当前版本号。
   *
   * 必须优先问原生：CF.appInfo() 用的是 core.web.js 里的常量，
   * 换版本时容易忘了同步；原生读的是安装包真实的 versionName，永远准。
   */
  function currentVersion() {
    if (NATIVE && window.CleanFrame.appInfo) {
      try {
        const raw = window.CleanFrame.appInfo();
        const info = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (info && info.version) return String(info.version);
      } catch (e) {}
    }
    const cf = CF.appInfo ? CF.appInfo() : null;
    return (cf && cf.version) || '1.0.0';
  }

  function openExternal(url) {
    if (NATIVE && window.CleanFrame.openUrl) {
      try {
        window.CleanFrame.openUrl(url);
        return;
      } catch (e) {}
    }
    window.open(url, '_blank', 'noopener');
  }

  /** 比较 1.2.10 与 1.2.9：按段比数字，不能直接字符串比 */
  function compareVersion(a, b) {
    const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i += 1) {
      const x = pa[i] || 0;
      const y = pb[i] || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  async function fetchLatestRelease(timeoutMs) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch('https://api.github.com/repos/' + REPO_SLUG + '/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' },
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 检查更新。APK 没法静默升级，所以这里只负责"告诉用户有没有新版本"，
   * 真正的安装交给系统（用户点一下确认）。
   * GitHub 在国内可能连不上，失败要给出人能懂的下一步，而不是干瞪眼。
   */
  async function checkUpdate() {
    const btn = $('#checkUpdateBtn');
    const hint = $('#updateHint');
    if (btn && btn.getAttribute('aria-busy') === 'true') return;

    const current = currentVersion();

    if (btn) btn.setAttribute('aria-busy', 'true');
    if (hint) hint.textContent = '正在检查…';

    try {
      const rel = await fetchLatestRelease(8000);
      const latest = String(rel.tag_name || '').replace(/^v/i, '');
      if (latest && compareVersion(latest, current) > 0) {
        if (hint) hint.textContent = '有新版本 ' + latest;
        const yes = await confirmDialog({
          title: '发现新版本 ' + latest,
          body: '当前是 ' + current + '。下载新版本后直接覆盖安装，设置和记录都会保留。',
          ok: '去下载',
          cancel: null,
        });
        if (yes) openExternal(REPO_RELEASES);
      } else {
        if (hint) hint.textContent = '已是最新 ' + current;
        await confirmDialog({
          title: '已是最新版本',
          body: '当前 ' + current + '，不用更新。',
          ok: '好',
          cancel: null,
        });
      }
    } catch (e) {
      if (hint) hint.textContent = '检查失败，可打开项目主页';
      const yes = await confirmDialog({
        title: '检查更新失败',
        body: '连不上 GitHub，多半是网络限制。可以直接打开项目主页看有没有新版本。',
        ok: '打开项目主页',
        cancel: null,
      });
      if (yes) openExternal(REPO_URL);
    } finally {
      if (btn) btn.setAttribute('aria-busy', 'false');
    }
  }

  function openSettings() {
    syncThemeChoices();
    syncPrefsUI();
    const page = $('#settingsPage');
    page.classList.remove('is-closing');
    page.hidden = false;
    page.scrollTop = 0;
    document.body.style.overflow = 'hidden';
  }

  function closeSettings() {
    const page = $('#settingsPage');
    if (page.hidden) return;
    page.classList.add('is-closing');
    setTimeout(() => {
      page.hidden = true;
      page.classList.remove('is-closing');
      document.body.style.overflow = '';
    }, 160);
  }

  window.__cfIncoming = function (text) {
    if (!text) return;
    const raw = String(text);
    if (!CF.extractLinks(raw).length && !CF.awemeIdFromText(raw)) return;
    $('#linkInput').value = raw.trim();
    window.scrollTo(0, 0);
    runParse();
  };

  /** 原生下载器回报：done = 这次真正落地的条数，failed = 失败条数 */
  window.__cfSaved = function (done, failed) {
    onSaved(Number(done) || 0, Number(failed) || 0);
  };

  function boot() {
    initTheme();
    // 启动就把设置同步一遍：localStorage 可能因为端口变化丢了，
    // 这里从原生兜底读回来并回写 localStorage，后面各处读到的才一致
    const initialPrefs = loadPrefs();
    try {
      if (!localStorage.getItem(PREF_KEY)) {
        localStorage.setItem(PREF_KEY, JSON.stringify(initialPrefs));
      }
    } catch (e) {}
    renderHistory();

    $('#parseBtn').addEventListener('click', runParse);
    $('#pasteBtn').addEventListener('click', pasteFromClipboard);
    $('#clearBtn').addEventListener('click', () => {
      $('#linkInput').value = '';
      $('#results').replaceChildren();
      clearAlerts();
      setHint('');
      $('#linkInput').focus();
    });
    $('#clearHistory')?.addEventListener('click', async () => {
      const n = loadHistory().length;
      if (n && !(await confirmDialog({ title: '清空提取记录', body: '移除 ' + n + ' 条最近记录？', ok: '清空', danger: true }))) return;
      localStorage.removeItem(HISTORY_KEY);
      renderHistory();
      syncPrefsUI();
    });

    const helpSheet = $('#helpSheet');
    $('#helpBtn').addEventListener('click', () => openSheet(helpSheet));
    $('#closeHelp').addEventListener('click', () => closeSheet(helpSheet));
    bindSheet(helpSheet);
    $('#openHelpBtn')?.addEventListener('click', () => openSheet(helpSheet));

    // 免责声明默认收起，点开再看，不写在脸上
    $('#aboutLicenceBtn')?.addEventListener('click', () => {
      const box = $('#licenceBox');
      if (!box) return;
      const open = box.hidden;
      box.hidden = !open;
      $('#aboutLicenceBtn')?.setAttribute('aria-expanded', String(open));
    });

    $('#aboutRepoBtn')?.addEventListener('click', () => openExternal(REPO_URL));
    $('#checkUpdateBtn')?.addEventListener('click', checkUpdate);

    $('#settingsBtn').addEventListener('click', openSettings);
    $('#settingsBack').addEventListener('click', closeSettings);

    $('#autoPasteBtn')?.addEventListener('click', () => {
      const p = loadPrefs();
      p.autoPaste = !p.autoPaste;
      savePrefs(p);
      syncPrefsUI();
    });

    $('#confirmDelBtn')?.addEventListener('click', () => {
      const p = loadPrefs();
      p.confirmDel = !p.confirmDel;
      savePrefs(p);
      syncPrefsUI();
    });

    $('#clearHistoryBtn')?.addEventListener('click', async () => {
      const n = loadHistory().length;
      if (!n) return;
      const p = loadPrefs();
      if (p.confirmDel) {
        const yes = await confirmDialog({
          title: '清空提取记录',
          body: '将移除本机保存的 ' + n + ' 条最近记录，已下载的文件不会受影响。',
          ok: '清空',
          danger: true,
        });
        if (!yes) return;
      }
      localStorage.removeItem(HISTORY_KEY);
      renderHistory();
      syncPrefsUI();
    });

    $('#clearHistory')?.addEventListener('click', async () => {
      const n = loadHistory().length;
      if (n && !(await confirmDialog({ title: '清空提取记录', body: '移除 ' + n + ' 条最近记录？', ok: '清空', danger: true }))) return;
      localStorage.removeItem(HISTORY_KEY);
      renderHistory();
      syncPrefsUI();
    });

    $('#viewerSave').addEventListener('click', (e) => {
      const img = viewer.list[viewer.index];
      if (!img) return;
      triggerSave(e.currentTarget, img.url, CF.safeFilename(viewer.item.desc, viewer.base, '.jpg', viewer.index, viewer.platform));
    });

    bindViewerGestures();
    bindPlayer();

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#settingsPage').hidden) closeSettings();
    });

    document.querySelectorAll('.choice[data-mode]').forEach((b) => {
      b.addEventListener('click', () => setThemeMode(b.dataset.mode));
    });

    const ver = currentVersion();
    $('#versionText').textContent = ver;
    const hintNode = $('#updateHint');
    if (hintNode) hintNode.textContent = '当前 ' + ver;

    $('#linkInput').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') runParse();
    });

    const params = new URLSearchParams(location.search);
    const incoming =
      params.get('url') || params.get('link') || (location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : '');
    if (incoming && CF.extractLinks(incoming).length) {
      $('#linkInput').value = incoming;
      runParse();
      return;
    }

    let last = localStorage.getItem(QUERY_KEY);
    if (!last && NATIVE && window.CleanFrame.kvGet) {
      try {
        last = window.CleanFrame.kvGet(QUERY_KEY) || '';
        if (last) localStorage.setItem(QUERY_KEY, last);
      } catch (e) {}
    }
    if (last) $('#linkInput').value = last;

    // 告诉原生"上次解析的是哪一条"，让它在后台先把那一部作品预取好，
    // 用户再点提取时就不用重新走一遍页面导航
    if (NATIVE && window.CleanFrame.prime && last) {
      try {
        window.CleanFrame.prime(last);
      } catch (e) {}
    }

    promptClipboardHint();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
