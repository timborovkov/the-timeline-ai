import { pipeline, Readable } from 'node:stream';
import { crc32, createDeflateRaw } from 'node:zlib';

export interface ZipEntry {
  name: string;
  body: AsyncIterable<Uint8Array>;
}

const MAX_ZIP32 = 0xffffffff;
const VERSION = 20;
// Sizes follow the data (bit 3), names are UTF-8 (bit 11).
const FLAGS = 0x0808;
const DEFLATE = 8;

function dosTimestamp(date: Date): number {
  const day =
    ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const time =
    (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  return ((day << 16) | time) >>> 0;
}

function assertZip32(value: number): void {
  if (value > MAX_ZIP32) throw new Error('Export is too large for one archive');
}

/**
 * Writes a ZIP while its entries are still being read, one entry at a time, so
 * neither an entry nor the archive is ever held in memory.
 */
export async function* zipStream(
  entries: Iterable<ZipEntry>,
  modifiedAt: Date,
): AsyncGenerator<Buffer> {
  const timestamp = dosTimestamp(modifiedAt);
  const directory: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const start = offset;
    assertZip32(start);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(DEFLATE, 8);
    local.writeUInt32LE(timestamp, 10);
    local.writeUInt16LE(name.byteLength, 26);
    yield Buffer.concat([local, name]);
    offset += local.byteLength + name.byteLength;

    let crc = 0;
    let size = 0;
    let compressedSize = 0;
    const measured = async function* () {
      for await (const chunk of entry.body) {
        crc = crc32(chunk, crc);
        size += chunk.byteLength;
        yield chunk;
      }
    };
    // A failure in the entry destroys the deflate stream, which rethrows it here.
    const compressed = pipeline(
      Readable.from(measured(), { highWaterMark: 1 }),
      createDeflateRaw(),
      () => undefined,
    );
    for await (const chunk of compressed as AsyncIterable<Buffer>) {
      compressedSize += chunk.byteLength;
      yield chunk;
    }
    assertZip32(size);
    assertZip32(compressedSize);

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(compressedSize, 8);
    descriptor.writeUInt32LE(size, 12);
    yield descriptor;
    offset += compressedSize + descriptor.byteLength;

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(VERSION, 4);
    central.writeUInt16LE(VERSION, 6);
    central.writeUInt16LE(FLAGS, 8);
    central.writeUInt16LE(DEFLATE, 10);
    central.writeUInt32LE(timestamp, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressedSize, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.byteLength, 28);
    central.writeUInt32LE(start, 42);
    directory.push(central, name);
  }

  assertZip32(offset);
  const directoryBody = Buffer.concat(directory);
  const count = directory.length / 2;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directoryBody.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([directoryBody, end]);
}
