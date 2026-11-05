import type { Panel, Project } from '../shared/types';

/** One sidebar group: a repository checkout plus the worktrees opened from it. */
export interface ProjectGroup { key: string; main: Project; worktrees: Project[] }

/**
 * Group by Herdr's repo key instead of by path. A worktree whose main checkout is
 * not open stays a top-level project, so it can never disappear from the list.
 */
export function groupProjects(projects: Project[]): ProjectGroup[] {
  const mainByRepo = new Map<string, Project>();
  for (const project of projects) {
    if (project.worktree && !project.worktree.isLinked) mainByRepo.set(project.worktree.repoKey, project);
  }
  const groups: ProjectGroup[] = [];
  const byMainId = new Map<string, ProjectGroup>();
  for (const project of projects) {
    if (project.worktree?.isLinked && mainByRepo.has(project.worktree.repoKey)) continue;
    const group: ProjectGroup = { key: project.worktree?.isLinked ? `worktree:${project.id}` : project.worktree?.repoKey ?? `project:${project.id}`, main: project, worktrees: [] };
    groups.push(group);
    byMainId.set(project.id, group);
  }
  for (const project of projects) {
    if (!project.worktree?.isLinked) continue;
    const main = mainByRepo.get(project.worktree.repoKey);
    const group = main ? byMainId.get(main.id) : undefined;
    if (group) group.worktrees.push(project);
    // The orphan group was already created in the first pass; do not add it twice.
  }
  return groups;
}

/** The panel branch is already read from the checkout, which is the real branch name. */
export function projectBranch(project: Project, panels: Panel[]): string {
  return panels.find(panel => panel.projectId === project.id && panel.branch)?.branch ?? '';
}

// Trunk branches stay quiet; only a working branch needs to stand out at a glance.
const QUIET_BRANCHES = new Set(['main', 'master', 'trunk', 'develop', 'development']);
export function isWorkBranch(branch: string): boolean {
  return Boolean(branch) && !QUIET_BRANCHES.has(branch);
}

/**
 * A readable suggestion beats an empty field: use the session topic when it has
 * ASCII words, otherwise a timestamp Herdr can still accept and the user can edit.
 */
export function suggestWorktreeBranch(title: string, now = new Date(), attempt = 0): string {
  const slug = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const stamp = `${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  const branch = slug.length >= 3 ? `feature/${slug}` : `worktree/${stamp}`;
  return attempt > 0 ? `${branch}-${attempt + 1}` : branch;
}
