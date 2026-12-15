/**
 * Minimal photo metadata reader for the upload page. Reads the EXIF fields the
 * photos section shows (camera, exposure, dates, GPS) and the place names
 * Lightroom writes to XMP, from JPEG and HEIC files. Runs in the browser.
 *
 * Every field is optional: a missing or malformed block yields fewer fields,
 * never an error.
 */

export interface PhotoMetadata {
  make?: string;
  model?: string;
  /** EXIF DateTimeOriginal as ISO 8601; with an offset only when the file has one. */
  takenAt?: string;
  /** EXIF DateTimeDigitized (creation), same format as takenAt. */
  createdAt?: string;
  iso?: number;
  fNumber?: number;
  /** Shutter speed as shown, e.g. "1/250" or "2". */
  exposureTime?: string;
  lat?: number;
  lng?: number;
  /** EXIF orientation, 1 to 8. */
  orientation?: number;
  /** Pixel size after orientation, when the file states it. */
  width?: number;
  height?: number;
  /** Place names from XMP (Lightroom's IPTC location fields). */
  city?: string;
  state?: string;
  country?: string;
  title?: string;
  description?: string;
}

type Tags = Map<number, unknown>;

class Reader {
  readonly view: DataView;
  readonly little: boolean;
  constructor(view: DataView, little: boolean) {
    this.view = view;
    this.little = little;
  }
  u16(offset: number) { return this.view.getUint16(offset, this.little); }
  u32(offset: number) { return this.view.getUint32(offset, this.little); }
  i32(offset: number) { return this.view.getInt32(offset, this.little); }
}

const TYPE_SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

function readIfd(reader: Reader, tiffStart: number, ifdOffset: number): Tags {
  const tags: Tags = new Map();
  const view = reader.view;
  const start = tiffStart + ifdOffset;
  if (start + 2 > view.byteLength) return tags;
  const count = reader.u16(start);
  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = reader.u16(entry);
    const type = reader.u16(entry + 2);
    const n = reader.u32(entry + 4);
    const size = (TYPE_SIZES[type] ?? 0) * n;
    if (!size) continue;
    const valueOffset = size <= 4 ? entry + 8 : tiffStart + reader.u32(entry + 8);
    if (valueOffset + size > view.byteLength) continue;
    const values: (number | string)[] = [];
    if (type === 2) {
      let text = '';
      for (let j = 0; j < n; j++) {
        const code = view.getUint8(valueOffset + j);
        if (!code) break;
        text += String.fromCharCode(code);
      }
      tags.set(tag, text.trim());
      continue;
    }
    for (let j = 0; j < n; j++) {
      const at = valueOffset + j * (TYPE_SIZES[type] ?? 1);
      if (type === 1 || type === 7) values.push(view.getUint8(at));
      else if (type === 3) values.push(reader.u16(at));
      else if (type === 4) values.push(reader.u32(at));
      else if (type === 9) values.push(reader.i32(at));
      else if (type === 5 || type === 10) {
        const num = type === 5 ? reader.u32(at) : reader.i32(at);
        const den = type === 5 ? reader.u32(at + 4) : reader.i32(at + 4);
        values.push(den ? num / den : 0);
        // Keep the fraction for shutter speeds such as 1/250.
        if (tag === 0x829a) tags.set(-tag, [num, den]);
      }
    }
    tags.set(tag, n === 1 ? values[0] : values);
  }
  return tags;
}

function exifDate(value: unknown, offset: unknown) {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value);
  if (!match || match[1] === '0000') return undefined;
  const [, y, mo, d, h, mi, s] = match;
  const zone = typeof offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : '';
  // Without an offset the time is left naive; the CMS reads naive times in
  // the site time zone.
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${zone}`;
}

function shutter(tags: Tags) {
  const fraction = tags.get(-0x829a) as [number, number] | undefined;
  const seconds = tags.get(0x829a);
  if (typeof seconds !== 'number' || seconds <= 0) return undefined;
  if (seconds >= 1) return String(Number(seconds.toFixed(1)));
  if (fraction && fraction[0] === 1) return `1/${fraction[1]}`;
  return `1/${Math.round(1 / seconds)}`;
}

function gps(tags: Tags, refTag: number, valueTag: number, negative: string) {
  const value = tags.get(valueTag);
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const [deg, min, sec] = value as number[];
  const decimal = deg + min / 60 + sec / 3600;
  if (!Number.isFinite(decimal) || (decimal === 0 && !tags.has(refTag))) return undefined;
  return tags.get(refTag) === negative ? -decimal : decimal;
}

function parseTiff(view: DataView, start: number, result: PhotoMetadata) {
  if (start + 8 > view.byteLength) return;
  const order = view.getUint16(start);
  if (order !== 0x4949 && order !== 0x4d4d) return;
  const reader = new Reader(view, order === 0x4949);
  if (reader.u16(start + 2) !== 42) return;
  const ifd0 = readIfd(reader, start, reader.u32(start + 4));
  const exifPointer = ifd0.get(0x8769);
  const gpsPointer = ifd0.get(0x8825);
  const exif = typeof exifPointer === 'number' ? readIfd(reader, start, exifPointer) : new Map();
  const gpsTags = typeof gpsPointer === 'number' ? readIfd(reader, start, gpsPointer) : new Map();

  const str = (value: unknown) => typeof value === 'string' && value ? value : undefined;
  result.make = str(ifd0.get(0x010f));
  result.model = str(ifd0.get(0x0110));
  const orientation = ifd0.get(0x0112);
  if (typeof orientation === 'number' && orientation >= 1 && orientation <= 8) result.orientation = orientation;
  result.takenAt = exifDate(exif.get(0x9003), exif.get(0x9011));
  result.createdAt = exifDate(exif.get(0x9004), exif.get(0x9012)) ?? exifDate(ifd0.get(0x0132), exif.get(0x9010));
  const iso = exif.get(0x8827);
  const isoValue = Array.isArray(iso) ? iso[0] : iso;
  if (typeof isoValue === 'number' && isoValue > 0) result.iso = isoValue;
  const fNumber = exif.get(0x829d);
  if (typeof fNumber === 'number' && fNumber > 0) result.fNumber = Math.round(fNumber * 10) / 10;
  result.exposureTime = shutter(exif);
  const lat = gps(gpsTags, 1, 2, 'S');
  const lng = gps(gpsTags, 3, 4, 'W');
  if (lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    result.lat = Math.round(lat * 1e6) / 1e6;
    result.lng = Math.round(lng * 1e6) / 1e6;
  }
  const width = exif.get(0xa002);
  const height = exif.get(0xa003);
  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 && !result.width) {
    const swap = (result.orientation ?? 1) >= 5;
    result.width = swap ? height : width;
    result.height = swap ? width : height;
  }
}

function decodeText(bytes: Uint8Array) {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function xmpValue(xmp: string, name: string) {
  // Attribute form: photoshop:City="Brooklyn"
  const attribute = new RegExp(`${name}="([^"]*)"`).exec(xmp);
  // Element form, including rdf:Alt lists: <dc:title><rdf:Alt><rdf:li>…
  const element = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xmp);
  let value = attribute?.[1] ?? element?.[1];
  if (!value) return undefined;
  const li = /<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/.exec(value);
  if (li) value = li[1];
  const text = value.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&amp;/g, '&').trim();
  return text || undefined;
}

function parseXmp(xmp: string, result: PhotoMetadata) {
  result.city = xmpValue(xmp, 'photoshop:City');
  result.state = xmpValue(xmp, 'photoshop:State');
  result.country = xmpValue(xmp, 'photoshop:Country');
  result.title = xmpValue(xmp, 'dc:title');
  result.description = xmpValue(xmp, 'dc:description');
}

const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0';

function parseJpeg(view: DataView, result: PhotoMetadata) {
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xd9 || marker === 0xda) break;
    const length = view.getUint16(offset + 2);
    const segment = offset + 4;
    if (marker === 0xe1 && segment + 6 <= view.byteLength) {
      const head = decodeText(new Uint8Array(view.buffer, view.byteOffset + segment, Math.min(XMP_HEADER.length, length - 2)));
      if (head.startsWith('Exif\0')) parseTiff(view, segment + 6, result);
      else if (head === XMP_HEADER) {
        parseXmp(decodeText(new Uint8Array(view.buffer, view.byteOffset + segment + XMP_HEADER.length, length - 2 - XMP_HEADER.length)), result);
      }
    }
    // Start-of-frame markers carry the stored pixel size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && !result.width) {
      const height = view.getUint16(segment + 1);
      const width = view.getUint16(segment + 3);
      const swap = (result.orientation ?? 1) >= 5;
      result.width = swap ? height : width;
      result.height = swap ? width : height;
    }
    offset = segment + length - 2;
  }
}

interface Box { type: string; start: number; content: number; end: number }

function boxes(view: DataView, start: number, end: number): Box[] {
  const found: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = String.fromCharCode(view.getUint8(offset + 4), view.getUint8(offset + 5), view.getUint8(offset + 6), view.getUint8(offset + 7));
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (size === 0) size = end - offset;
    if (size < header || offset + size > end) break;
    found.push({ type, start: offset, content: offset + header, end: offset + size });
    offset += size;
  }
  return found;
}

function parseHeic(view: DataView, result: PhotoMetadata) {
  const meta = boxes(view, 0, view.byteLength).find((box) => box.type === 'meta');
  if (!meta) return;
  // meta is a full box: skip version and flags.
  const children = boxes(view, meta.content + 4, meta.end);
  const items = new Map<number, { type: string; contentType?: string }>();
  const iinf = children.find((box) => box.type === 'iinf');
  if (iinf) {
    const version = view.getUint8(iinf.content);
    const entriesStart = iinf.content + 4 + (version === 0 ? 2 : 4);
    for (const infe of boxes(view, entriesStart, iinf.end).filter((box) => box.type === 'infe')) {
      const infeVersion = view.getUint8(infe.content);
      if (infeVersion < 2) continue;
      const id = infeVersion === 2 ? view.getUint16(infe.content + 4) : view.getUint32(infe.content + 4);
      const typeAt = infe.content + 4 + (infeVersion === 2 ? 2 : 4) + 2;
      const type = String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + typeAt, 4));
      let contentType: string | undefined;
      if (type === 'mime') {
        const rest = decodeText(new Uint8Array(view.buffer, view.byteOffset + typeAt + 4, infe.end - typeAt - 4));
        contentType = rest.split('\0')[1];
      }
      items.set(id, { type, contentType });
    }
  }
  const locations = new Map<number, { offset: number; length: number }>();
  const iloc = children.find((box) => box.type === 'iloc');
  if (iloc) {
    const version = view.getUint8(iloc.content);
    let at = iloc.content + 4;
    const sizes = view.getUint16(at);
    at += 2;
    const offsetSize = sizes >> 12;
    const lengthSize = (sizes >> 8) & 0xf;
    const baseSize = (sizes >> 4) & 0xf;
    const indexSize = version >= 1 ? sizes & 0xf : 0;
    const readN = (n: number) => {
      const value = n === 8 ? Number(view.getBigUint64(at)) : n === 4 ? view.getUint32(at) : n === 2 ? view.getUint16(at) : 0;
      at += n;
      return value;
    };
    const count = version < 2 ? readN(2) : readN(4);
    for (let i = 0; i < count && at < iloc.end; i++) {
      const id = version < 2 ? readN(2) : readN(4);
      if (version >= 1) at += 2; // construction method
      at += 2; // data reference index
      const base = readN(baseSize);
      const extents = readN(2);
      let first: { offset: number; length: number } | undefined;
      for (let e = 0; e < extents; e++) {
        if (indexSize) readN(indexSize);
        const offset = readN(offsetSize);
        const length = readN(lengthSize);
        first ??= { offset: base + offset, length };
      }
      if (first) locations.set(id, first);
    }
  }
  for (const [id, item] of items) {
    const location = locations.get(id);
    if (!location || location.offset + location.length > view.byteLength) continue;
    if (item.type === 'Exif') {
      // The Exif item starts with the offset to the TIFF header.
      const headerOffset = view.getUint32(location.offset);
      parseTiff(view, location.offset + 4 + headerOffset, result);
    } else if (item.type === 'mime' && item.contentType?.includes('rdf+xml')) {
      parseXmp(decodeText(new Uint8Array(view.buffer, view.byteOffset + location.offset, location.length)), result);
    }
  }
  // HEIC pixel size: the largest ispe property, swapped for 90/270° rotation.
  const iprp = children.find((box) => box.type === 'iprp');
  const ipco = iprp && boxes(view, iprp.content, iprp.end).find((box) => box.type === 'ipco');
  if (ipco) {
    let best: { width: number; height: number } | undefined;
    let rotated = false;
    for (const property of boxes(view, ipco.content, ipco.end)) {
      if (property.type === 'ispe') {
        const width = view.getUint32(property.content + 4);
        const height = view.getUint32(property.content + 8);
        if (!best || width * height > best.width * best.height) best = { width, height };
      } else if (property.type === 'irot') {
        rotated = (view.getUint8(property.content) & 0x3) % 2 === 1;
      }
    }
    if (best) {
      result.width = rotated ? best.height : best.width;
      result.height = rotated ? best.width : best.height;
    }
  }
}

/** Read metadata from the start of a photo file. */
export async function readPhotoMetadata(file: Blob): Promise<PhotoMetadata> {
  const result: PhotoMetadata = {};
  try {
    const buffer = await file.arrayBuffer();
    const view = new DataView(buffer);
    if (view.byteLength > 4 && view.getUint16(0) === 0xffd8) parseJpeg(view, result);
    else if (view.byteLength > 12 && view.getUint32(4) === 0x66747970) parseHeic(view, result);
  } catch (error) {
    console.warn('[photos] Could not read photo metadata.', error);
  }
  for (const key of Object.keys(result) as (keyof PhotoMetadata)[]) if (result[key] === undefined) delete result[key];
  return result;
}

/** Camera name as shown: model, prefixed by make unless the model already includes it. */
export function cameraName(meta: PhotoMetadata) {
  const make = meta.make?.trim();
  const model = meta.model?.trim();
  if (!model) return make || undefined;
  if (!make || model.toLowerCase().startsWith(make.split(' ')[0].toLowerCase())) return model;
  const shortMake = make.replace(/\s+(corporation|imaging|co\.?,? ?ltd\.?|company)$/i, '').trim();
  return `${shortMake} ${model}`;
}

export function placeName(meta: PhotoMetadata) {
  const parts = [meta.city, meta.state, meta.country].filter(Boolean);
  return parts.length ? parts.join(', ') : undefined;
}
