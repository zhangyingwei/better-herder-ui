import { defaultSchema } from 'rehype-sanitize';
import type { Project } from '../shared/types';

/** Rendered Markdown may link to files, so the sanitizer has to allow `file:` hrefs. */
export const fileMarkdownSchema = { ...defaultSchema, protocols: { ...defaultSchema.protocols, href: [...(defaultSchema.protocols?.href || []), 'file'] } };

/** Resolve links against the document, never against the workbench's own URL. */
export function resolveFileLink(href: string, project: Project, sourcePath = ''): string | null {
  let value = href.trim();
  try { value = decodeURIComponent(value); } catch { return null; }
  if (!value || value.startsWith('#') || value.startsWith('//') || /[\0\r\n\\]/.test(value)) return null;
  const root = project.path.replace(/\/$/, '');
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname && url.hostname !== 'localhost') return null;
      value = decodeURIComponent(url.pathname);
      if (!value.startsWith(`${root}/`)) return null;
    } catch { return null; }
  } else if (/^[a-z][a-z\d+.-]*:/i.test(value.replace(/:\d+(?::\d+)?$/, ''))) return null;
  value = value.split(/[?#]/, 1)[0].replace(/:\d+(?::\d+)?$/, '');
  const absolute = value.startsWith('/');
  if (value.startsWith(`${root}/`)) value = value.slice(root.length + 1);
  else if (absolute) value = value.slice(1);
  const documentPath = sourcePath.startsWith(`${root}/`) ? sourcePath.slice(root.length + 1) : sourcePath;
  const parts = absolute ? [] : documentPath.split('/').slice(0, -1);
  for (const part of value.split('/')) {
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
