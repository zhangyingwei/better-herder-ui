import type { Panel, Project } from '../../shared/types';
import { Icon } from '../ui/primitives/icon';
import { isWorkBranch } from '../worktree';

export interface TitleMetaProps {
  panel: Panel;
  project?: Project;
  projectRepo?: Project;
  mobile: boolean;
}

/**
 * The top bar's second line: the branch first, then the worktree context.
 * A visible repo name already proves the checkout is a linked worktree, so the
 * badge is only a fallback — when the name is missing, or when the phone hides
 * the repo line. It shares the branch chip's height and radius; the hierarchy
 * comes from colour, not a smaller font.
 */
export function TitleMeta({ panel, project, projectRepo, mobile }: TitleMetaProps) {
  const worktree = Boolean(project?.worktree?.isLinked);
  const repoName = projectRepo?.name || project?.worktree?.repoName;
  return (
    <span className="title-meta">
      <span
        className={`branch-label ${panel.branch ? (isWorkBranch(panel.branch) ? 'is-work' : '') : 'is-empty'}`}
        title={panel.branch ? `Git 分支：${panel.branch}` : '这个目录没有关联 Git 仓库'}
      >
        <Icon name="branch" size={11} />
        <span className="branch-name">{panel.branch || '未关联 Git 分支'}</span>
      </span>
      {worktree && (mobile || !repoName) && <span className="worktree-badge">worktree</span>}
      {worktree && repoName && !mobile && (
        <>
          <span className="title-meta-sep" aria-hidden="true">·</span>
          <span className="worktree-repo" title={repoName}>{repoName}</span>
        </>
      )}
    </span>
  );
}
