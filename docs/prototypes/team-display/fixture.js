/* Shared data for all team-display prototypes. Do not change per-variant.
   Statuses mirror the real TeamMemberView DTO: submitted is "waiting for acceptance", never "done". */
(function () {
  const members = [
    { key: 'arch', name: '架构', role: '双会话状态与发送路径', level: 'senior', kind: 'omp', state: 'running', identity: 'session', canRead: true, canSend: true, live: true, agentStatus: 'running', turn: 2, attempts: 1, startedAt: '2026-11-20T09:20:00+08:00', model: 'magpie/deepseek/deepseek-flash' },
    { key: 'backend', name: '后端', role: '写路径、故障与安全', level: 'senior', kind: 'omp', state: 'running', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'running', blocked: true, waiting: 'approval', turn: 2, attempts: 2, startedAt: '2026-11-20T09:22:00+08:00', model: 'magpie/deepseek/deepseek-flash' },
    { key: 'frontend', name: '前端', role: '右栏承载与交互', level: 'mid', kind: 'omp', state: 'running', identity: 'session', canRead: true, canSend: true, live: true, agentStatus: 'running', turn: 1, attempts: 1, startedAt: '2026-11-20T09:25:00+08:00', model: 'magpie/deepseek/deepseek-flash' },
    { key: 'qa', name: '测试', role: '映射、写入校验与生命周期反例', level: 'senior', kind: 'omp', state: 'submitted', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'done', turn: 1, attempts: 1, startedAt: '2026-11-20T09:26:00+08:00', endedAt: '2026-11-20T10:05:00+08:00' },
    { key: 'accept', name: '验收', role: '独立验收与 9 分标准', level: 'senior', kind: 'omp', state: 'submitted', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'done', turn: 1, attempts: 1, startedAt: '2026-11-20T09:28:00+08:00', endedAt: '2026-11-20T10:12:00+08:00' },
    { key: 'docs', name: '文档', role: '功能边界与运行说明', level: 'mid', kind: 'omp', state: 'submitted', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'done', turn: 1, attempts: 1, startedAt: '2026-11-20T09:30:00+08:00', endedAt: '2026-11-20T10:08:00+08:00' },
    { key: 'ops', name: '运维', role: '部署与回滚路径', level: 'mid', kind: 'omp', state: 'failed', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'error', turn: 1, attempts: 2, startedAt: '2026-11-20T09:30:00+08:00', endedAt: '2026-11-20T09:52:00+08:00', reason: '成员运行失败：构建步骤退出 1' },
    { key: 'security', name: '安全', role: '跨 workspace 写路径审计', level: 'senior', kind: 'omp', state: 'closed', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'done', turn: 1, attempts: 1, startedAt: '2026-11-20T09:24:00+08:00', endedAt: '2026-11-20T09:45:00+08:00' },
    { key: 'performance', name: '性能与稳定性', role: '长会话、双挂载与流式更新', level: 'senior', kind: 'omp', state: 'closed', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'done', turn: 1, attempts: 1, startedAt: '2026-11-20T09:32:00+08:00', endedAt: '2026-11-20T10:00:00+08:00' },
    { key: 'ux', name: '交互', role: '双会话交互与防误发', level: 'senior', kind: 'omp', state: 'submitted', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'done', turn: 1, attempts: 1, startedAt: '2026-11-20T09:27:00+08:00', endedAt: '2026-11-20T10:09:00+08:00' },
    { key: 'migration', name: '数据迁移', role: '旧 run.json 兼容', level: 'mid', kind: 'omp', state: 'closed', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'done', turn: 1, attempts: 1, startedAt: '2026-11-20T09:31:00+08:00', endedAt: '2026-11-20T09:40:00+08:00' },
    { key: 'contract', name: '契约测试', role: '成员会话缺失场景', level: 'mid', kind: 'omp', state: 'running', identity: 'pane-only', canRead: false, canSend: false, live: true, agentStatus: 'running', turn: 1, attempts: 1, startedAt: '2026-11-20T09:33:00+08:00', reason: 'weeco 未记录这个成员的会话，无法绑定' },
    { key: 'release', name: '发布', role: '版本与升级窗口', level: 'mid', kind: 'omp', state: 'closed', identity: 'session', canRead: true, canSend: false, live: true, agentStatus: 'done', turn: 1, attempts: 1, startedAt: '2026-11-20T09:35:00+08:00', endedAt: '2026-11-20T10:15:00+08:00' },
    { key: 'observer', name: '观察员', role: '会话已被其他窗口占用', level: 'mid', kind: 'omp', state: 'running', identity: 'mismatch', canRead: false, canSend: false, live: true, agentStatus: 'running', turn: 1, attempts: 1, startedAt: '2026-11-20T09:36:00+08:00', reason: '成员会话已被其他窗口占用，已停止绑定' },
  ];

  const roles = ['后端', '前端', '测试', '验收', '文档', '运维', '安全', '性能', '交互', '迁移'];
  const states = ['running', 'submitted', 'closed', 'submitted', 'running', 'failed'];
  function stressMembers(count = 40) {
    return Array.from({ length: count }, (_, index) => {
      const state = states[index % states.length];
      const waiting = index % 9 === 0;
      return {
        key: `member-${index + 1}`,
        name: `成员${String(index + 1).padStart(2, '0')}`,
        role: roles[index % roles.length] + '轮次',
        level: index % 3 === 0 ? 'senior' : 'mid',
        kind: 'omp',
        state,
        identity: 'session',
        canRead: true,
        canSend: state === 'running' && !waiting,
        live: true,
        agentStatus: state === 'running' ? 'running' : state === 'failed' ? 'error' : 'done',
        blocked: waiting,
        waiting: waiting ? 'approval' : undefined,
        turn: (index % 3) + 1,
        attempts: 1,
        startedAt: `2026-11-20T09:${String(10 + (index % 40)).padStart(2, '0')}:00+08:00`,
        endedAt: state === 'running' ? undefined : `2026-11-20T10:${String(5 + (index % 50)).padStart(2, '0')}:00+08:00`,
        reason: state === 'failed' ? '成员运行失败' : undefined,
      };
    });
  }

  window.TEAM_FIXTURE = {
    team: {
      runId: 'r-2f8c1a9d7b3e',
      title: '会员增长与结算重构',
      closed: false,
      ambiguous: false,
      updatedAt: '2026-11-20T10:42:00+08:00',
      leadAgent: { name: 'weeco 负责人', kind: 'claude', model: 'DeepSeek-V4.1-Flash' },
    },
    members,
    stressMembers,
    leadMessages: [
      { role: 'user', text: '团队条要能承载 10 人以上：成员状态可扫读，别再用一条横向滚动塞满；点成员仍然在右栏打开同一个会话。' },
      { role: 'assistant', text: '我把工作拆成架构、服务端写路径、前端承载三条线，另外安排测试、验收和文档跟进。等待审批的后端需要先处理，失败的运维需要重新派发。' },
      { role: 'user', text: '先出几个原型我对比一下，重点是大团队的可读性和视觉层级。' },
    ],
    counts: { running: 3, submitted: 4, failed: 1, closed: 4, unbound: 2, total: 14 },
  };
})();
