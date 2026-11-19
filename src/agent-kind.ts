import type { AgentKind } from '../shared/types';

/** The same names the launch picker and tab tooltips use. */
export const KIND_LABELS: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi', omp: 'OMP' };
