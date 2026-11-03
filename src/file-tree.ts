import { isAbsolutePath } from './path-utils';

/** Paths the preview treats as outside the project tree and the file rail. */
export function isExternalFilePath(path: string): boolean {
  return isAbsolutePath(path) || path.startsWith('~/') || path.startsWith('~\\');
}

/** Whether a project-relative file sits below a directory; the project root is ''. */
export function fileInsideDirectory(directory: string, file: string): boolean {
  return Boolean(file) && (directory === '' || file.startsWith(`${directory}/`));
}
