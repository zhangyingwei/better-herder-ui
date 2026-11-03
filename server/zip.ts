import { PassThrough, type Readable } from 'node:stream';
import { ZipFile } from 'yazl';

/** One file or folder inside a downloadable archive. */
export interface ZipEntry {
  /** Path inside the archive; folders end with a slash. */
  name: string;
  mtime: Date;
  size: number;
  directory?: boolean;
  /**
   * Opens the file only when yazl reaches this entry. The callback form keeps a large
   * archive from holding thousands of file descriptors open at once.
   */
  open?: (callback: (error: Error | null, stream?: Readable) => void) => void;
}

/** Stream a ZIP without buffering the archive in memory. */
export function createZipStream(entries: ZipEntry[]): Readable {
  const zip = new ZipFile();
  const output = zip.outputStream as PassThrough;
  // yazl reports bad entries and unreadable files on the ZipFile itself; without this
  // bridge an archive that fails midway would leave the HTTP response hanging.
  zip.on('error', error => output.destroy(error instanceof Error ? error : new Error(String(error))));
  for (const entry of entries) {
    if (entry.directory) {
      zip.addEmptyDirectory(entry.name, { mtime: entry.mtime });
    } else if (entry.size === 0) {
      zip.addBuffer(Buffer.alloc(0), entry.name, { mtime: entry.mtime });
    } else {
      if (!entry.open) throw new Error(`归档条目缺少文件流：${entry.name}`);
      zip.addReadStreamLazy(entry.name, { size: entry.size, mtime: entry.mtime }, callback => {
        entry.open?.((error, stream) => {
          if (error) return callback(error, undefined as unknown as NodeJS.ReadableStream);
          if (!stream) return callback(new Error(`无法读取归档条目：${entry.name}`), undefined as unknown as NodeJS.ReadableStream);
          // yazl pipes the stream after this callback returns; an unreadable file mid-archive
          // must fail the response, not emit an unhandled error on the file stream.
          stream.on('error', streamError => output.destroy(streamError));
          callback(null, stream);
        });
      });
    }
  }
  zip.end();
  return output;
}
