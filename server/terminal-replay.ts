/**
 * Bounded replay buffer for a terminal session.
 *
 * A replay is delivered once, on attach, so it cannot be paged: frames are kept
 * in order and the oldest ones are dropped once `maxBytes` is exceeded. After
 * any eviction the replay no longer paints a complete screen, so `truncated`
 * stays set until the caller resets it with a new full frame. The attach-time
 * snapshot is formatted here but produced by the caller.
 */

export interface ReplayChunk {
  data: string;
  bytes: number;   // 原始字节数（不是 JS 字符数）
  full: boolean;
}

export interface ReplayAppendResult {
  /** 本次 append 是否发生淘汰。 */
  evicted: boolean;
  /** 淘汰后 replay 是否处于“不完整”状态。 */
  truncated: boolean;
  /** 淘汰的总字节数。 */
  evictedBytes: number;
}

export const REPLAY_CLEAR = '\x1b[0m\x1b[2J\x1b[H';
export const REPLAY_TRUNCATED_NOTICE = '（较早的终端输出已截断）\r\n';

/** The evicted prefix must be at least this large before it is worth a splice. */
const COMPACT_MIN_EVICTED = 1024;

interface StoredChunk {
  data: string;
  bytes: number;
}

/** `maxBytes <= 0` and non-finite caps cannot hold a byte; one byte is the honest minimum. */
function normalizeMaxBytes(maxBytes: number): number {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return 1;
  return Math.max(1, Math.floor(maxBytes));
}

/** Trusting `bytes` keeps UTF-8 accounting in the byte stream's hands; bad values fall back to the text. */
function normalizeChunkBytes(data: string, bytes: number): number {
  if (Number.isFinite(bytes) && bytes > 0) return Math.floor(bytes);
  return Buffer.byteLength(data, 'utf8');
}

export class TerminalReplay {
  readonly maxBytes: number;
  private chunks: StoredChunk[] = [];
  /** Oldest live chunk; entries before it were evicted and await compaction. */
  private head = 0;
  private storedBytes = 0;
  private isTruncated = false;
  private joined: string | undefined;

  constructor(maxBytes: number) {
    this.maxBytes = normalizeMaxBytes(maxBytes);
  }

  get bytes(): number { return this.storedBytes; }

  get truncated(): boolean { return this.isTruncated; }

  /** 已保留内容拼接；调用者负责只在未截断时直接使用。 */
  text(): string {
    if (this.joined === undefined) {
      const live = new Array<string>(this.chunks.length - this.head);
      for (let index = this.head; index < this.chunks.length; index++) live[index - this.head] = this.chunks[index].data;
      this.joined = live.join('');
    }
    return this.joined;
  }

  /** 追加一帧；full=true 时先清空（视为新基线）。 */
  append(chunk: ReplayChunk): ReplayAppendResult {
    if (chunk.full) this.reset();
    const bytes = normalizeChunkBytes(chunk.data, chunk.bytes);
    if (chunk.data.length === 0 && bytes === 0) {
      return { evicted: false, truncated: this.isTruncated, evictedBytes: 0 };
    }
    this.chunks.push({ data: chunk.data, bytes });
    this.storedBytes += bytes;
    let evictedBytes = 0;
    while (this.storedBytes > this.maxBytes && this.head < this.chunks.length) {
      // A single frame larger than the cap is dropped whole: its tail would
      // start mid-sequence and repaint less than nothing.
      const oldest = this.chunks[this.head];
      this.head++;
      this.storedBytes -= oldest.bytes;
      evictedBytes += oldest.bytes;
    }
    if (evictedBytes > 0) {
      this.isTruncated = true;
      this.compact();
    }
    this.joined = undefined;
    return { evicted: evictedBytes > 0, truncated: this.isTruncated, evictedBytes };
  }

  /**
   * Drop the evicted prefix once it dominates the array so a long stream does
   * not accumulate dead entries. One splice per >=1024 evictions keeps each
   * append amortized O(1).
   */
  private compact(): void {
    const live = this.chunks.length - this.head;
    if (this.head >= COMPACT_MIN_EVICTED && this.head > live) {
      this.chunks.splice(0, this.head);
      this.head = 0;
    }
  }

  /** 清空并重置 truncated。 */
  reset(): void {
    this.chunks = [];
    this.head = 0;
    this.storedBytes = 0;
    this.isTruncated = false;
    this.joined = undefined;
  }

  /** 截断时给 attach 的安全回退文本：清屏 + 提示，不拼接半截流。 */
  fallbackText(): string {
    return REPLAY_CLEAR + REPLAY_TRUNCATED_NOTICE;
  }

  /**
   * 给 attach 的快照文本：清屏 + 快照，原样保留快照字节。
   * 快照是屏幕转储、不含光标位置；补换行会把晚加入端的光标推到末行之后，
   * 只有快照本身以换行结尾时才保留该换行。
   */
  snapshotText(snapshot: string): string {
    return REPLAY_CLEAR + snapshot;
  }
}
