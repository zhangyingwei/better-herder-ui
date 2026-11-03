import { api } from './api';

interface DownloadTicket { url: string; name: string }

/**
 * Ask the server for a one-shot ticket, then hand the URL to the browser so the file or
 * ZIP streams to disk. A blob would hold the whole archive in page memory first.
 */
export async function downloadProjectPath(projectId: string, path: string): Promise<void> {
  const ticket = await api<DownloadTicket>(`/api/projects/${encodeURIComponent(projectId)}/download-ticket`, {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
  const link = document.createElement('a');
  link.href = ticket.url;
  link.download = ticket.name;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
