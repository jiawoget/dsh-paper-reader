import { inflateRawSync } from 'node:zlib';
import { fail, isRecord } from './library-base.js';

interface ZipEntryMeta {
  method: number;
  compressed: number;
  uncompressed: number;
  localOffset: number;
}
export interface ZipArchive {
  names(): string[];
  read(name: string): Buffer | undefined;
  readText(name: string): string | undefined;
}

const MAX_ENTRIES = 2_000;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const RATIO_FLOOR = 65_536;
const MAX_RATIO = 100;
const UTF8 = new TextDecoder();
const u16 = (b: Buffer, o: number) => b.readUInt16LE(o);
const u32 = (b: Buffer, o: number) => b.readUInt32LE(o);
const u64 = (b: Buffer, o: number) => Number(b.readBigUInt64LE(o));

function check(ok: boolean, message: string, status = 400): void {
  if (!ok) {
    fail(message, status);
  }
}

function readDirectory(b: Buffer) {
  let eocd = -1;
  for (let p = b.length - 22; p >= Math.max(0, b.length - 65_557); p--) {
    if (u32(b, p) === 0x06054b50 && u16(b, p + 20) === b.length - p - 22) {
      eocd = p;
      break;
    }
  }
  check(eocd >= 0, 'This file is not a valid ZIP archive.');
  const d0 = u16(b, eocd + 4);
  const d1 = u16(b, eocd + 6);
  const dTotal = u16(b, eocd + 8);
  let total = u16(b, eocd + 10);
  let cdSize = u32(b, eocd + 12);
  let cdOffset = u32(b, eocd + 16);
  let multi = (d0 | d1) !== 0 || dTotal !== total;
  if (
    Math.max(d0, d1, dTotal, total) === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    const loc = eocd - 20;
    const z64 = loc >= 0 && u32(b, loc) === 0x07064b50 ? u64(b, loc + 8) : -1;
    check(
      z64 >= 0 && z64 + 56 <= loc && u32(b, z64) === 0x06064b50,
      'The archive central directory is damaged.'
    );
    total = u64(b, z64 + 32);
    cdSize = u64(b, z64 + 40);
    cdOffset = u64(b, z64 + 48);
    multi =
      (u32(b, loc + 4) | u32(b, z64 + 16) | u32(b, z64 + 20)) !== 0 ||
      u32(b, loc + 16) > 1 ||
      u64(b, z64 + 24) !== total;
  }
  check(!multi, 'Multi-disk ZIP archives are not supported.', 415);
  check(total <= MAX_ENTRIES, 'This archive contains too many entries.', 413);
  check(cdOffset >= 0 && cdOffset + cdSize <= eocd, 'The archive central directory is damaged.');
  return { total, cdOffset, cdEnd: cdOffset + cdSize, eocd };
}

function resolveZip64(b: Buffer, start: number, end: number, meta: ZipEntryMeta): void {
  const keys = (['uncompressed', 'compressed', 'localOffset'] as const).filter(
    k => meta[k] === 0xffffffff
  );
  for (let p = start; keys.length && p + 4 <= end;) {
    const blockEnd = p + 4 + u16(b, p + 2);
    if (u16(b, p) === 0x0001 && blockEnd <= end) {
      check(p + 4 + keys.length * 8 <= blockEnd, 'The archive entry header is truncated.');
      keys.forEach((k, i) => {
        meta[k] = u64(b, p + 4 + i * 8);
      });
      return;
    }
    p = blockEnd;
  }
  check(!keys.length, 'The archive entry header is truncated.');
}

function readCdEntry(b: Buffer, pos: number, cdEnd: number, eocd: number) {
  check(
    pos + 46 <= cdEnd && u32(b, pos) === 0x02014b50,
    'The archive central directory is damaged.'
  );
  const flags = u16(b, pos + 8);
  const method = u16(b, pos + 10);
  check((flags & 1) === 0, 'Password-protected archives are not supported.', 415);
  check(method === 0 || method === 8, 'Unsupported ZIP compression method.', 415);
  const nameEnd = pos + 46 + u16(b, pos + 28);
  const extraEnd = nameEnd + u16(b, pos + 30);
  const nextPos = extraEnd + u16(b, pos + 32);
  check(nextPos <= cdEnd, 'The archive entry header is truncated.');
  const name = b.toString(flags & 0x0800 ? 'utf8' : 'latin1', pos + 46, nameEnd);
  check(
    Boolean(name) && !/[\0\\]|^\/|^[a-zA-Z]:/.test(name) && !name.split('/').includes('..'),
    'The archive contains an unsafe entry path.'
  );
  const meta: ZipEntryMeta = {
    method,
    compressed: u32(b, pos + 20),
    uncompressed: u32(b, pos + 24),
    localOffset: u32(b, pos + 42)
  };
  resolveZip64(b, nameEnd, extraEnd, meta);
  check(meta.uncompressed <= MAX_ENTRY_BYTES, 'An archive entry exceeds the 16 MB limit.', 413);
  check(
    method === 0
      ? meta.compressed === meta.uncompressed
      : meta.compressed > 0 || meta.uncompressed === 0,
    'Invalid archive entry size.'
  );
  check(
    !(
      meta.uncompressed > RATIO_FLOOR &&
      meta.compressed > 0 &&
      meta.uncompressed / meta.compressed > MAX_RATIO
    ),
    'The archive exceeds the safe compression ratio.',
    413
  );
  check(meta.localOffset + 30 <= eocd, 'The archive entry offset is out of bounds.');
  return { name, meta, nextPos };
}

function extractEntry(b: Buffer, entry: ZipEntryMeta, remaining: number): Buffer {
  const off = entry.localOffset;
  check(off + 30 <= b.length && u32(b, off) === 0x04034b50, 'The archive local header is damaged.');
  const start = off + 30 + u16(b, off + 26) + u16(b, off + 28);
  check(start + entry.compressed <= b.length, 'The archive entry payload is truncated.');
  check(entry.uncompressed <= remaining, 'The archive exceeds the 64 MB uncompressed limit.', 413);
  const raw = b.subarray(start, start + entry.compressed);
  if (entry.method === 0) {
    return Buffer.from(raw);
  }
  const cap = entry.compressed ? Math.max(RATIO_FLOOR, entry.compressed * MAX_RATIO) : 0;
  let out: Buffer;
  try {
    out = inflateRawSync(raw, { maxOutputLength: Math.min(MAX_ENTRY_BYTES, remaining, cap) });
  } catch (err) {
    check(
      !(isRecord(err) && err.code === 'ERR_BUFFER_TOO_LARGE'),
      'The archive exceeds safe decompression limits.',
      413
    );
    fail('The compressed archive entry is corrupted.', 400);
  }
  check(out.length === entry.uncompressed, 'The archive entry size does not match its header.');
  return out;
}

export function openZip(bytes: Buffer): ZipArchive {
  const { total, cdOffset, cdEnd, eocd } = readDirectory(bytes);
  const entries = new Map<string, ZipEntryMeta>();
  for (let i = 0, pos = cdOffset, declared = 0; i < total; i++) {
    const { name, meta, nextPos } = readCdEntry(bytes, pos, cdEnd, eocd);
    declared += meta.uncompressed;
    check(declared <= MAX_TOTAL_BYTES, 'The archive exceeds the 64 MB uncompressed limit.', 413);
    if (!name.endsWith('/')) {
      check(!entries.has(name), 'The archive contains duplicate entries.');
      entries.set(name, meta);
    }
    pos = nextPos;
  }
  const cache = new Map<string, Buffer>();
  let extracted = 0;
  const read = (name: string): Buffer | undefined => {
    const cached = cache.get(name);
    const entry = entries.get(name);
    if (cached || !entry) {
      return cached;
    }
    const out = extractEntry(bytes, entry, MAX_TOTAL_BYTES - extracted);
    extracted += out.length;
    cache.set(name, out);
    return out;
  };
  return {
    names: () => [...entries.keys()],
    read,
    readText: name => {
      const buf = read(name);
      return buf && UTF8.decode(buf);
    }
  };
}
