export type ClaudePermissionMode = 'default' | 'manual' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions';

export interface ClaudePermissionModeOption {
  id: ClaudePermissionMode;
  label: string;
  description: string;
  danger?: boolean;
}

/** Claude Code 2.1.312 `--permission-mode` choices; `default` leaves the flag out. */
export const CLAUDE_PERMISSION_MODES: readonly ClaudePermissionModeOption[] = [
  { id: 'default', label: 'default', description: '不添加参数，由 Claude Code 自身配置决定' },
  { id: 'manual', label: 'manual', description: '大多数修改文件、执行命令或访问网络前询问' },
  { id: 'acceptEdits', label: 'acceptEdits', description: '自动接受文件编辑，命令仍按规则询问' },
  { id: 'plan', label: 'plan', description: '只研究并提出计划，不修改源代码' },
  { id: 'auto', label: 'auto', description: '由分类器审查命令，减少询问；不可用时 CLI 会降级' },
  { id: 'dontAsk', label: 'dontAsk', description: '不弹出权限询问，仍受规则限制' },
  { id: 'bypassPermissions', label: 'bypassPermissions', description: '跳过所有权限检查，仅用于可信任务', danger: true },
];

export function isClaudePermissionMode(value: unknown): value is ClaudePermissionMode {
  return typeof value === 'string' && CLAUDE_PERMISSION_MODES.some(mode => mode.id === value);
}

/** The launch arguments for a chosen mode; `default`, no mode, and other agent kinds add nothing. */
export function permissionModeArgs(kind: string, mode: ClaudePermissionMode | undefined): string[] {
  return kind === 'claude' && mode !== undefined && mode !== 'default' ? ['--permission-mode', mode] : [];
}
