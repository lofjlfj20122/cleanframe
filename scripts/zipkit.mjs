/**
 * zipkit.mjs — 极简 ZIP 重写器（只为让 APK 里的 assets 使用正确的正斜杠路径）
 *
 * 背景：aapt2 的 -A 参数在 Windows 上递归目录时会把条目名写成 assets\www\app.js，
 *      而 Android 的 AssetManager 只认正斜杠，导致 getAssets().open("www/index.html")
 *      必然失败（真机上是白屏 / not found）。
 *
 * 做法：读出 aapt2 产出的 APK，解压全部条目后用自己的 writer 重写一遍，
 *      条目名为正斜杠；resources.arsc 保持 stored（未压缩），满足 Android 的对齐要求。
 *      最后交给 zipalign 做 4 字节对齐。
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/* ---------------- CRC32 ---------------- */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/* ---------------- 读 ---------------- */

/** 解析中央目录，返回 [{ name, method, crc, compSize, size, localOffset, flags }] */
export function readEntries(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 65536);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 zip：找不到 EOCD');

  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('中央目录损坏 @' + off);
    entries.push({
      flags: buf.readUInt16LE(off + 8),
      method: buf.readUInt16LE(off + 10),
      crc: buf.readUInt32LE(off + 16),
      compSize: buf.readUInt32LE(off + 20),
      size: buf.readUInt32LE(off + 24),
      nameLen: buf.readUInt16LE(off + 28),
      extraLen: buf.readUInt16LE(off + 30),
      commentLen: buf.readUInt16LE(off + 32),
      localOffset: buf.readUInt32LE(off + 42),
      name: buf.toString('utf8', off + 46, off + 46 + buf.readUInt16LE(off + 28)),
    });
    off += 46 + entries[i].nameLen + entries[i].extraLen + entries[i].commentLen;
  }
  return entries;
}

/** 取出条目解压后的原始内容 */
export function readEntryData(buf, entry) {
  const lo = entry.localOffset;
  if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error('local header 损坏: ' + entry.name);
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + entry.compSize);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) return zlib.inflateRawSync(raw);
  throw new Error('不支持的压缩方式 ' + entry.method + ': ' + entry.name);
}

/* ---------------- 写 ---------------- */

class ZipWriter {
  constructor() {
    this.chunks = [];
    this.offset = 0;
    this.entries = [];
  }

  /** @param {string} name 必须是正斜杠路径 */
  add(name, data, { store = false } = {}) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = crc32(raw);
    let method = store ? 0 : 8;
    let body = raw;
    if (!store) {
      const deflated = zlib.deflateRawSync(raw, { level: 9 });
      if (deflated.length < raw.length) body = deflated;
      else method = 0; // 压不动就原样存，避免变大
    }
    const nameBuf = Buffer.from(name.replace(/\\/g, '/'), 'utf8');

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12); // 固定日期，保证可复现
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    this.chunks.push(local, body);
    this.entries.push({
      nameBuf,
      method,
      crc,
      compSize: body.length,
      size: raw.length,
      localOffset: this.offset,
    });
    this.offset += local.length + body.length;
  }

  finish() {
    const cdStart = this.offset;
    const cds = [];
    for (const e of this.entries) {
      const h = Buffer.alloc(46 + e.nameBuf.length);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(20, 4);
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(e.method, 10);
      h.writeUInt16LE(0, 12);
      h.writeUInt16LE(0x21, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(e.compSize, 20);
      h.writeUInt32LE(e.size, 24);
      h.writeUInt16LE(e.nameBuf.length, 28);
      h.writeUInt16LE(0, 30);
      h.writeUInt16LE(0, 32);
      h.writeUInt16LE(0, 34);
      h.writeUInt16LE(0, 36);
      h.writeUInt32LE(0, 38);
      h.writeUInt32LE(e.localOffset, 42);
      e.nameBuf.copy(h, 46);
      cds.push(h);
    }
    const cdBuf = Buffer.concat(cds);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20);
    return Buffer.concat([...this.chunks, cdBuf, eocd]);
  }
}

/* ---------------- 组装 ---------------- */

/** 必须保持未压缩（stored）的条目：Android 要求 resources.arsc 可直接 mmap */
const STORED = new Set(['resources.arsc']);

/**
 * 读 srcApk，丢掉所有 assets/* 条目，写入 dir 下的文件为 `${prefix}/<rel>`，
 * 再把 extraFiles（如 classes.dex）追加进去，最后写出 dstApk。
 *
 * @returns {{assets:number, total:number}}
 */
export function rebuildApk(srcApkPath, { assetDir, prefix = 'assets', extraFiles = {}, dstApk }) {
  const src = fs.readFileSync(srcApkPath);
  const entries = readEntries(src);
  const w = new ZipWriter();
  let assets = 0;

  for (const e of entries) {
    // 只有这次要重写 assets 时，才丢掉旧的（含 aapt2 写歪的反斜杠条目）
    if (assetDir && /^assets[\\/]/.test(e.name)) continue;
    if (extraFiles[e.name]) continue; // 由调用方重新写入
    w.add(e.name, readEntryData(src, e), { store: STORED.has(e.name) });
  }

  if (assetDir) {
    (function walk(dir, rel) {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name);
        const next = rel ? rel + '/' + item.name : item.name;
        if (item.isDirectory()) walk(full, next);
        else if (item.isFile()) {
          w.add(prefix + '/' + next, fs.readFileSync(full));
          assets += 1;
        }
      }
    })(assetDir, '');
  }

  for (const [name, data] of Object.entries(extraFiles)) {
    w.add(name, data, { store: STORED.has(name) });
  }

  fs.writeFileSync(dstApk, w.finish());
  return { assets, total: w.entries.length };
}

/** 只追加/替换顶层文件（如 classes.dex），保留 assets 不动 */
export function addTopLevelFile(apkPath, name, data) {
  rebuildApk(apkPath, { assetDir: null, extraFiles: { [name]: data }, dstApk: apkPath });
}
