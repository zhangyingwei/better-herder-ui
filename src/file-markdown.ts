import { defaultSchema } from 'rehype-sanitize';
import type { Project } from '../shared/types';
import { isAbsolutePath, isWindowsPath, isWithin, normalizePath, samePath } from './path-utils';

/** Rendered Markdown may link to files, so the sanitizer has to allow `file:` hrefs. */
export const fileMarkdownSchema = { ...defaultSchema, protocols: { ...defaultSchema.protocols, href: [...(defaultSchema.protocols?.href || []), 'file'] } };

/** Resolve a project-relative source path without assuming a POSIX separator. */
function projectRelative(value: string, project: Project): string | null {
  if (!value) return '';
  if (!isAbsolutePath(value)) return isWindowsPath(project.path) ? value.replace(/\\/g, '/') : value;
  if (samePath(value, project.path)) return '';
  if (!isWithin(project.path, value)) return null;
  const root = normalizePath(project.path);
  return normalizePath(value).slice(root.length).replace(/^\/+/, '');
}

/** Resolve links against the document, never against the workbench's own URL. */
export function resolveFileLink(href: string, project: Project, sourcePath = ''): string | null {
  let value = href.trim();
  try { value = decodeURIComponent(value); } catch { return null; }
  if (!value || value.startsWith('#') || value.startsWith('//') || /[\0\r\n]/.test(value)) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) {
    if (!/^file:/i.test(value)) return null;
    try {
      const url = new URL(value);
      if (url.hostname && url.hostname !== 'localhost') return null;
      value = decodeURIComponent(url.pathname + url.hash);
      // file:///C:/... leaves a URL slash before the Windows drive letter.
      if (/^\/[A-Za-z]:[\\/]/.test(value)) value = value.slice(1);
    } catch { return null; }
  }
  value = value.split(/[?#]/, 1)[0].replace(/:\d+(?::\d+)?$/, '');
  if (!value) return null;

  let fromRoot = false;
  if (isAbsolutePath(value)) {
    if (isWithin(project.path, value)) {
      const root = normalizePath(project.path);
      value = normalizePath(value).slice(root.length).replace(/^\/+/, '');
      fromRoot = true;
    } else if (value.startsWith('/') && !isWindowsPath(value)) {
      // Root-relative POSIX links stay project-relative, matching the file rail.
      value = value.slice(1);
      fromRoot = true;
    } else {
      return null;
    }
  }
  if (!value) return null;

  const windows = isWindowsPath(project.path) || isWindowsPath(sourcePath);
  const relativeValue = windows ? value.replace(/\\/g, '/') : value;
  const source = projectRelative(sourcePath, project);
  const parts = fromRoot || !source ? [] : source.split('/').slice(0, -1);
  for (const part of relativeValue.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!parts.length) return null; parts.pop(); }
    else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

/** The project-relative path plus any line suffix, ready for `onOpenFile`. */
export function fileLinkReference(href: string, project: Project, sourcePath = ''): string | null {
  const path = resolveFileLink(href, project, sourcePath);
  if (!path) return null;
  const location = decodeURIComponent(href.trim()).match(/(?:#L\d+(?:C\d+)?(?:-L\d+)?|:\d+(?::\d+)?)$/)?.[0] || '';
  return `${path}${location}`;
}
