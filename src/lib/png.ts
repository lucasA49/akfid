// Petit générateur d'icônes PNG (icône par défaut quand le commerce n'a pas de logo).
import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function hexToRgb(hex: string): [number, number, number] {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  const n = parseInt(match?.[1] ?? '1f2937', 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(typeAndData));
  return Buffer.concat([length, typeAndData, crc]);
}

/** Carré arrondi de la couleur du commerce, avec un rond clair au centre. */
export function iconPng(size: number, hex: string): Buffer {
  const [r, g, b] = hexToRgb(hex);
  const radius = size * 0.22;
  const dot = size * 0.2;
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) {
      const cx = Math.min(Math.max(x + 0.5, radius), size - radius);
      const cy = Math.min(Math.max(y + 0.5, radius), size - radius);
      const inside = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= radius;
      const inDot = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) <= dot;
      const offset = 1 + x * 4;
      if (inDot) row.set([255, 255, 255, 235], offset);
      else if (inside) row.set([r, g, b, 255], offset);
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // 8 bits par canal
  header[9] = 6; // RGBA
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export const isPng = (buffer: Uint8Array | null | undefined): buffer is Uint8Array =>
  Boolean(buffer) && buffer!.length > 8 && Buffer.from(buffer!).subarray(0, 8).equals(PNG_SIGNATURE);
