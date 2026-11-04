import { isAbsolutePath, isWindowsPath, isWithin, normalizePath, samePath } from './path-utils';

export interface FileReference {
  /** Decoded reference, including any line suffix, suitable for onOpenFile. */
  reference: string;
  path: string;
  line?: number;
  column?: number;
  endLine?: number;
}

const fileExtension = /\.(?:[cm]?[jt]sx?|jsonc?|mdx?|markdown|txt|css|s[ac]ss|less|html?|svg|xml|ya?ml|toml|ini|env|lock|sh|bash|zsh|sql|py|go|rs|java|rb|php|vue|svelte|kt|swift|c|cpp|h|hpp|cs|dart|ipynb|pdf|png|jpe?g|gif|webp|ico|avif|bmp|csv|log|wav|mp3|m4a|ogg|flac|mp4|webm|mov)$/i;
const namedFile = /^(?:(?:README|LICENSE|CHANGELOG|CONTRIBUTING|AGENTS)(?:\.[\w.-]+)?|(?:package|tsconfig|jsconfig)\.json|(?:vite|vitest|eslint|prettier)\.config\.[cm]?[jt]s|Dockerfile|Makefile|\.gitignore|\.gitattributes|\.npmrc|\.env(?:\.[\w.-]+)?)$/i;
const domainSuffix = /\.(?:com|org|net|edu|gov|mil|int|io|ai|app|dev|co|cn|uk|us|de|fr|jp|au|ca|me|xyz|info|biz|online|site|tech)$/i;

/** Recognition only: the file API must still validate the path against its project root. */
export function parseFileReference(value: string, options: { explicit?: boolean } = {}): FileReference | null {
  if (!value || value.length > 4096 || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  let source = value.trim();
  if (/^file:/i.test(source)) {
    if (!/^file:\/\//i.test(source)) return null;
    try {
      const url = new URL(source);
      if ((url.hostname && url.hostname !== 'localhost') || url.search) return null;
      source = url.pathname + url.hash;
      // file:///C:/... leaves a URL slash before the Windows drive letter.
      if (/^\/[A-Za-z]:[\\/]/.test(source)) source = source.slice(1);
    } catch { return null; }
  }
  let reference: string;
  try { reference = decodeURIComponent(source); } catch { return null; }
  const windowsAbsolute = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/.test(reference);
  if (!reference || /[\u0000-\u001f\u007f<>|;&`$?!*=\[\]{}]/u.test(reference)) return null;
  if (/^(?:[a-z][a-z\d+.-]*:\/\/|\/\/|mailto:)/i.test(reference)) return null;
  let path = reference;
  const result: FileReference = { reference, path };
  const suffix = path.match(/(?::([1-9]\d*)(?::([1-9]\d*))?|#L([1-9]\d*)(?:C([1-9]\d*))?(?:-L([1-9]\d*))?)$/);
  if (suffix) {
    result.line = Number(suffix[1] ?? suffix[3]);
    if (suffix[2] ?? suffix[4]) result.column = Number(suffix[2] ?? suffix[4]);
    if (suffix[5]) result.endLine = Number(suffix[5]);
    if (![result.line, result.column, result.endLine].every(number => number === undefined || Number.isSafeInteger(number))) return null;
    if (result.endLine !== undefined && result.endLine < result.line) return null;
    path = path.slice(0, suffix.index);
  }
  const drive = /^[A-Za-z]:[\\/]/.test(path);
  const body = drive ? path.slice(2) : path;
  if (/[:#%]/u.test(body) || path.includes('//') || !/^[\p{L}\p{N}_./\\~@+() -]+$/u.test(body)) return null;
  const segments = path.split(/[\\/]/);
  const basename = segments.at(-1) ?? '';
  if (!basename || basename === '.' || basename === '..') return null;
  if (!options.explicit && !fileExtension.test(basename) && !namedFile.test(basename)) return null;
  if (segments.length === 1) {
    if (/[\s@]/u.test(path) || path === 'localhost' || domainSuffix.test(path)) return null;
    // A numeric suffix must not turn an extensionless URI scheme into a file reference.
    if (suffix && !path.includes('.') && !namedFile.test(path)) return null;
  } else if (!drive && !windowsAbsolute && !/^(?:\/|\.\.?\/|~\/)/.test(path)) {
    // Bare domains and command prefixes are intentionally outside automatic recognition.
    if (/[\s.@]/u.test(segments[0]) || segments[0] === 'localhost') return null;
  }
  result.path = path;
  return result;
}

export interface FileReferenceMatch { start: number; end: number; reference: FileReference }

/**
 * Prepare a link for the preview. The server owns access decisions, so this only
 * normalizes spelling: a path outside the project stays as written instead of
 * being rejected here.
 */
export function previewReference(input: string, projectPath: string): { path: string; line?: number } {
  let path = input.replace(/^file:\/\//, '');
  try { path = decodeURIComponent(path); } catch { /* Keep literal file names. */ }
  // file:///C:/... leaves a URL slash before the drive letter.
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  const suffix = path.match(/(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+)?|#line=(\d+))$/i);
  const line = suffix ? Number(suffix[1] || suffix[2] || suffix[3]) : undefined;
  if (suffix) path = path.slice(0, suffix.index);
  // Windows links use backslashes and drive letters; compare on a normalized
  // form so an absolute link inside the project becomes project-relative.
  if (isAbsolutePath(path)) {
    const root = normalizePath(projectPath);
    const target = normalizePath(path);
    if (samePath(path, projectPath)) path = '';
    else if (isWithin(projectPath, path)) path = target.slice(root.length).replace(/^\/+/, '');
    else path = target;
  } else if (isWindowsPath(projectPath)) {
    path = path.replace(/\\/g, '/');
  }
  return { path: path.replace(/^\.\//, ''), ...(line === undefined ? {} : { line }) };
}

export function findFileReferences(text: string): FileReferenceMatch[] {
  const matches: FileReferenceMatch[] = [];
  // Protect the entire URL, including punctuation/query values that resemble project paths.
  const urls = [...text.matchAll(/(?:[a-z][a-z\d+.-]*:\/\/|mailto:|\/\/|(?:[\w-]+\.)+[a-z]{2,}\/|localhost\/)[^\s<>"'`]+/giu)]
    .filter(match => !parseFileReference(match[0].replace(/[)\]},.;:!?，。；：！？、]+$/u, '')))
    .map(match => ({ start: match.index, end: match.index + match[0].length }));
  for (const token of text.matchAll(/[^\s<>"'`()\[\]{},，。；：！？、]+/gu)) {
    const start = token.index;
    const candidate = token[0].replace(/[.;:!?]+$/u, '');
    const end = start + candidate.length;
    if (urls.some(url => start < url.end && end > url.start)) continue;
    const reference = parseFileReference(candidate);
    if (reference) matches.push({ start, end, reference });
  }
  return matches;
}
