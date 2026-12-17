'use strict';

const fs = require('node:fs');
const path = require('node:path');

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

class ZipError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipError';
  }
}

class Crc32 {
  constructor() { this.value = 0xFFFFFFFF; }
  update(buffer) {
    let c = this.value;
    for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xFF] ^ (c >>> 8);
    this.value = c;
    return this;
  }
  digest() { return (this.value ^ 0xFFFFFFFF) >>> 0; }
}

function validateArchivePath(name) {
  if (typeof name !== 'string' || !name.length || name.length > 1024) return false;
  if (name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  for (const part of name.split('/')) {
    if (!part || part === '.' || part === '..' || part.length > 220) return false;
  }
  return true;
}

function dosDateTime(date) {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { dosTime, dosDate };
}

function writeAll(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
  }
}

async function writeZip(outputPath, entries, options) {
  const opts = options || {};
  if (!Array.isArray(entries) || entries.length > 65535) throw new ZipError('ZIP 条目数量无效');
  const seen = new Set();
  const date = opts.date || new Date();
  const { dosTime, dosDate } = dosDateTime(date);
  const flags = 0x0808; // UTF-8 names + data descriptor
  const records = [];
  let fd = -1;
  let offset = 0;
  try {
    fd = fs.openSync(outputPath, 'wx', 0o600);
    for (const entry of entries) {
      if (!entry || !validateArchivePath(entry.name) || seen.has(entry.name)) throw new ZipError('ZIP 条目名称无效或重复');
      seen.add(entry.name);
      const nameBuf = Buffer.from(entry.name, 'utf8');
      let source;
      let size;
      if (Buffer.isBuffer(entry.data)) {
        source = { kind: 'buffer', value: entry.data };
        size = entry.data.length;
      } else if (entry.filePath) {
        const stat = fs.statSync(entry.filePath);
        if (!stat.isFile()) throw new ZipError('ZIP 条目不是普通文件');
        source = { kind: 'file', value: entry.filePath };
        size = stat.size;
      } else {
        source = { kind: 'buffer', value: Buffer.alloc(0) };
        size = 0;
      }
      if (!Number.isSafeInteger(size) || size > 0xFFFFFFFE) throw new ZipError('文件过大，无法写入 ZIP');
      offset += 30 + nameBuf.length;
      if (offset > 0xFFFFFFFE) throw new ZipError('备份体积超出 ZIP32 上限');
      const localOffset = offset - 30 - nameBuf.length;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034B50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(0, 8);
      local.writeUInt16LE(dosTime, 10);
      local.writeUInt16LE(dosDate, 12);
      local.writeUInt32LE(0, 14);
      local.writeUInt32LE(0, 18);
      local.writeUInt32LE(0, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28);
      writeAll(fd, local);
      writeAll(fd, nameBuf);
      const crc = new Crc32();
      let written = 0;
      if (source.kind === 'buffer') {
        crc.update(source.value);
        writeAll(fd, source.value);
        written = source.value.length;
      } else {
        for await (const chunk of fs.createReadStream(source.value)) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          crc.update(buf);
          writeAll(fd, buf);
          written += buf.length;
        }
      }
      if (written !== size) throw new ZipError('文件在备份期间发生变化，请重试');
      const crcValue = crc.digest();
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074B50, 0);
      descriptor.writeUInt32LE(crcValue, 4);
      descriptor.writeUInt32LE(size, 8);
      descriptor.writeUInt32LE(size, 12);
      writeAll(fd, descriptor);
      offset += size + 16;
      records.push({ nameBuf, crc: crcValue, size, localOffset });
    }
    const centralStart = offset;
    for (const record of records) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014B50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(flags, 8);
      header.writeUInt16LE(0, 10);
      header.writeUInt16LE(dosTime, 12);
      header.writeUInt16LE(dosDate, 14);
      header.writeUInt32LE(record.crc, 16);
      header.writeUInt32LE(record.size, 20);
      header.writeUInt32LE(record.size, 24);
      header.writeUInt16LE(record.nameBuf.length, 28);
      header.writeUInt16LE(0, 30);
      header.writeUInt16LE(0, 32);
      header.writeUInt16LE(0, 34);
      header.writeUInt16LE(0, 36);
      header.writeUInt32LE(0, 38);
      header.writeUInt32LE(record.localOffset, 42);
      writeAll(fd, header);
      writeAll(fd, record.nameBuf);
      offset += 46 + record.nameBuf.length;
    }
    const centralSize = offset - centralStart;
    if (offset > 0xFFFFFFFE) throw new ZipError('备份体积超出 ZIP32 上限');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054B50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(records.length, 8);
    end.writeUInt16LE(records.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(centralStart, 16);
    end.writeUInt16LE(0, 20);
    writeAll(fd, end);
    offset += 22;
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = -1;
    return { size: offset, entries: records.length };
  } catch (error) {
    if (fd !== -1) { try { fs.closeSync(fd); } catch (closeError) { /* ignore */ } }
    try { fs.unlinkSync(outputPath); } catch (unlinkError) { /* ignore */ }
    throw error;
  }
}

function readAt(fd, buffer, position) {
  let done = 0;
  while (done < buffer.length) {
    const n = fs.readSync(fd, buffer, done, buffer.length - done, position + done);
    if (n <= 0) throw new ZipError('ZIP 文件不完整');
    done += n;
  }
}

function inspectZip(zipPath, options) {
  const opts = options || {};
  const maxEntries = opts.maxEntries || 50000;
  const fd = fs.openSync(zipPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size < 22) throw new ZipError('ZIP 文件过短');
    const tailLen = Math.min(stat.size, 22 + 65535);
    const tail = Buffer.alloc(tailLen);
    readAt(fd, tail, stat.size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054B50 && tail.readUInt16LE(i + 20) === tailLen - i - 22) { eocd = i; break; }
    }
    if (eocd < 0) throw new ZipError('找不到 ZIP 目录结尾');
    const eocdAbs = stat.size - tailLen + eocd;
    if (tail.readUInt16LE(eocd + 4) !== 0 || tail.readUInt16LE(eocd + 6) !== 0) throw new ZipError('不支持分卷 ZIP');
    const entriesDisk = tail.readUInt16LE(eocd + 8);
    const entriesTotal = tail.readUInt16LE(eocd + 10);
    if (entriesDisk !== entriesTotal || entriesTotal === 0xFFFF) throw new ZipError('不支持 ZIP64 或分卷归档');
    if (entriesTotal > maxEntries) throw new ZipError('ZIP 条目数量超出限制');
    const centralSize = tail.readUInt32LE(eocd + 12);
    const centralStart = tail.readUInt32LE(eocd + 16);
    if (centralStart === 0xFFFFFFFF || centralSize === 0xFFFFFFFF || centralStart + centralSize !== eocdAbs) throw new ZipError('ZIP 中央目录位置无效');
    const central = Buffer.alloc(centralSize);
    readAt(fd, central, centralStart);
    const entries = [];
    const seen = new Set();
    let p = 0;
    for (let i = 0; i < entriesTotal; i++) {
      if (p + 46 > central.length || central.readUInt32LE(p) !== 0x02014B50) throw new ZipError('ZIP 中央目录损坏');
      const flags = central.readUInt16LE(p + 8);
      const method = central.readUInt16LE(p + 10);
      const crc = central.readUInt32LE(p + 16);
      const compSize = central.readUInt32LE(p + 20);
      const size = central.readUInt32LE(p + 24);
      const nameLen = central.readUInt16LE(p + 28);
      const extraLen = central.readUInt16LE(p + 30);
      const commentLen = central.readUInt16LE(p + 32);
      const diskStart = central.readUInt16LE(p + 34);
      const localOffset = central.readUInt32LE(p + 42);
      if ((flags & 1) !== 0) throw new ZipError('不支持加密 ZIP');
      if ((flags & ~(0x0800 | 0x0008)) !== 0) throw new ZipError('ZIP 使用了不支持的标志位');
      if (method !== 0) throw new ZipError('备份仅支持未压缩存储的 ZIP');
      if (compSize !== size || diskStart !== 0) throw new ZipError('ZIP 条目大小或分卷信息无效');
      if (p + 46 + nameLen + extraLen + commentLen > central.length) throw new ZipError('ZIP 中央目录越界');
      const nameBuf = central.subarray(p + 46, p + 46 + nameLen);
      const name = nameBuf.toString('utf8');
      if (!validateArchivePath(name)) throw new ZipError('ZIP 内含不安全路径');
      if (seen.has(name)) throw new ZipError('ZIP 内含重复条目');
      if (localOffset + 30 > centralStart) throw new ZipError('ZIP 本地文件头位置无效');
      const local = Buffer.alloc(30);
      readAt(fd, local, localOffset);
      if (local.readUInt32LE(0) !== 0x04034B50) throw new ZipError('ZIP 本地文件头损坏');
      const localFlags = local.readUInt16LE(6);
      const localMethod = local.readUInt16LE(8);
      const localNameLen = local.readUInt16LE(26);
      const localExtraLen = local.readUInt16LE(28);
      if (localFlags !== flags || localMethod !== method || localNameLen !== nameLen) throw new ZipError('ZIP 本地文件头与目录不一致');
      if ((flags & 8) === 0) {
        if (local.readUInt32LE(14) !== crc || local.readUInt32LE(18) !== compSize || local.readUInt32LE(22) !== size) throw new ZipError('ZIP 文件头校验值不一致');
      }
      const dataOffset = localOffset + 30 + localNameLen + localExtraLen;
      if (dataOffset + compSize > centralStart) throw new ZipError('ZIP 文件数据越界');
      const localName = Buffer.alloc(localNameLen);
      readAt(fd, localName, localOffset + 30);
      if (!localName.equals(nameBuf)) throw new ZipError('ZIP 本地文件名不一致');
      seen.add(name);
      entries.push({ name, size, crc, dataOffset, flags });
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (p !== central.length) throw new ZipError('ZIP 中央目录长度不匹配');
    return { entries, size: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

function extractZip(zipPath, destDir, entries, options) {
  const opts = options || {};
  const maxTotalBytes = opts.maxTotalBytes || 2 * 1024 * 1024 * 1024;
  let total = 0;
  for (const entry of entries) {
    if (!validateArchivePath(entry.name)) throw new ZipError('ZIP 内含不安全路径');
    total += entry.size;
    if (!Number.isSafeInteger(total) || total > maxTotalBytes) throw new ZipError('解压后的备份超出大小限制');
  }
  fs.mkdirSync(destDir, { recursive: true });
  const resolvedDest = path.resolve(destDir);
  const fd = fs.openSync(zipPath, 'r');
  try {
    for (const entry of entries) {
      const target = path.resolve(resolvedDest, ...entry.name.split('/'));
      if (target !== resolvedDest && !target.startsWith(resolvedDest + path.sep)) throw new ZipError('ZIP 路径越界');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      let out = -1;
      try {
        out = fs.openSync(target, 'wx', 0o600);
        const crc = new Crc32();
        let position = entry.dataOffset;
        let remaining = entry.size;
        const chunk = Buffer.allocUnsafe(64 * 1024);
        while (remaining > 0) {
          const want = Math.min(chunk.length, remaining);
          const got = fs.readSync(fd, chunk, 0, want, position);
          if (got <= 0) throw new ZipError('ZIP 文件数据不完整');
          const data = chunk.subarray(0, got);
          crc.update(data);
          writeAll(out, data);
          position += got;
          remaining -= got;
        }
        fs.fsyncSync(out);
        fs.closeSync(out);
        out = -1;
        if (crc.digest() !== entry.crc) throw new ZipError('ZIP 文件 CRC 校验失败：' + entry.name);
      } catch (error) {
        if (out !== -1) { try { fs.closeSync(out); } catch (closeError) { /* ignore */ } }
        try { fs.unlinkSync(target); } catch (unlinkError) { /* ignore */ }
        throw error;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return total;
}

module.exports = { ZipError, Crc32, validateArchivePath, writeZip, inspectZip, extractZip };
