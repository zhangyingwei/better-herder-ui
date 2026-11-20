/* Shared workbench shell for the team-display prototypes.
   Variants consume this API and only add their own team UI. */
(function () {
  const F = window.TEAM_FIXTURE;
  const params = new URLSearchParams(location.search);
  const state = {
    stress: params.get('members') === '40',
    closed: params.get('closed') === '1',
  };
  const clean = params.get('clean') === '1';
  const asOf = new Date(F.team.updatedAt);
  const listeners = new Set();
  let refs = null;
  let stack = [];
  let toastTimer = 0;
  let returnFocus = null;

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && stack.length) {
      event.preventDefault();
      popSide();
    }
  });

  const ic = {
    chevron: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>',
    back: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 3-5 5 5 5"/></svg>',
    close: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
    more: '<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.2" cy="8" r="1.15"/><circle cx="8" cy="8" r="1.15"/><circle cx="12.8" cy="8" r="1.15"/></svg>',
    panel: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M9.7 2.5v11"/></svg>',
    terminal: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="m5 6.5 2 2-2 2M8.5 10.5h2.5"/></svg>',
    search: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3 3"/></svg>',
    plus: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>',
    send: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 12.5V4M4.5 7.2 8 3.5l3.5 3.7"/></svg>',
    clip: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="m10.8 5.2-4.6 4.6a2 2 0 0 0 2.8 2.8l4.6-4.6a3.4 3.4 0 0 0-4.8-4.8L4.2 7.8a4.7 4.7 0 0 0 6.6 6.6l3-3"/></svg>',
    check: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.4 3 3 6-6.5"/></svg>',
    lock: '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.3a2.5 2.5 0 0 1 5 0V7"/></svg>',
    gear: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="8" cy="8" r="2"/><path d="M8 1.8v1.9M8 12.3v1.9M1.8 8h1.9M12.3 8h1.9M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M12.4 3.6l-1.3 1.3M4.9 11.1l-1.3 1.3"/></svg>',
    file: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/></svg>',
  };

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);

  const isBound = (m) => m.identity === 'session' && m.canRead !== false;

  function members() {
    const source = state.stress ? F.stressMembers(40) : F.members;
    if (!state.closed) return source.map((m) => ({ ...m }));
    return source.map((m) => {
      const bound = isBound(m);
      return {
        ...m,
        state: bound ? 'closed' : m.state,
        blocked: false,
        waiting: undefined,
        live: false,
        canSend: false,
        agentStatus: bound ? 'done' : m.agentStatus,
        endedAt: bound ? (m.endedAt || F.team.updatedAt) : m.endedAt,
      };
    });
  }

  function counts(list) {
    return {
      total: list.length,
      running: list.filter((m) => isBound(m) && m.state === 'running').length,
      blocked: list.filter((m) => isBound(m) && m.blocked).length,
      submitted: list.filter((m) => isBound(m) && m.state === 'submitted' && !m.blocked).length,
      failed: list.filter((m) => isBound(m) && m.state === 'failed').length,
      closed: list.filter((m) => isBound(m) && m.state === 'closed').length,
      unbound: list.filter((m) => !isBound(m)).length,
    };
  }

  function status(m) {
    if (!isBound(m)) return { key: 'unbound', label: '未绑定', tone: 'unbound' };
    if (m.blocked) return { key: 'blocked', label: '等待审批', tone: 'blocked' };
    if (m.state === 'running') return { key: 'running', label: '运行中', tone: 'running' };
    if (m.state === 'submitted') return { key: 'submitted', label: '已提交（等待验收）', tone: 'submitted' };
    if (m.state === 'failed') return { key: 'failed', label: '运行失败', tone: 'failed' };
    return { key: 'closed', label: '已结束', tone: 'closed' };
  }

  function groups(list) {
    const bound = list.filter(isBound);
    const result = [
      { key: 'attention', label: '需要你处理', members: bound.filter((m) => m.blocked || m.state === 'failed') },
      { key: 'running', label: '进行中', members: bound.filter((m) => m.state === 'running' && !m.blocked) },
      { key: 'submitted', label: '已提交 · 等待验收', members: bound.filter((m) => m.state === 'submitted' && !m.blocked) },
      { key: 'closed', label: '已结束', members: bound.filter((m) => m.state === 'closed') },
      { key: 'unbound', label: '未绑定', members: list.filter((m) => !isBound(m)) },
    ];
    return result.filter((g) => g.members.length);
  }

  function duration(m) {
    if (!m.startedAt) return null;
    const start = new Date(m.startedAt);
    const end = m.endedAt ? new Date(m.endedAt) : m.state === 'running' ? asOf : null;
    if (!end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    const minutes = Math.max(1, Math.round((end - start) / 60000));
    if (minutes < 60) return `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
  }

  function durationLabel(m) {
    const value = duration(m);
    if (!value) return '';
    return m.state === 'running' && !m.endedAt ? `已运行 ${value}` : `用时 ${value}`;
  }

  const kindLabel = (kind) => ({ claude: 'Claude', codex: 'Codex', pi: 'Pi', omp: 'OMP' }[kind] || 'Agent');

  function memberMeta(m) {
    const parts = [];
    if (m.turn) parts.push(`第 ${m.turn} 轮`);
    const dur = durationLabel(m);
    if (dur) parts.push(dur);
    if (m.attempts > 1) parts.push(`第 ${m.attempts} 次尝试`);
    return parts.join(' · ');
  }

  const levelLabel = (level) => ({ senior: '高级', mid: '中级', junior: '初级' }[level] || level || '');

  function getState() {
    const list = members();
    return { ...state, members: list, counts: counts(list) };
  }

  function onTeamState(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
  }

  function emitState() {
    const detail = getState();
    listeners.forEach((fn) => fn(detail));
    document.dispatchEvent(new CustomEvent('pt-team-state', { detail }));
  }

  function toast(text) {
    let node = document.querySelector('.pt-toast');
    if (!node) {
      node = document.createElement('div');
      node.className = 'pt-toast';
      node.setAttribute('role', 'status');
      document.body.appendChild(node);
    }
    node.textContent = text;
    requestAnimationFrame(() => node.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
  }

  function emitSide() {
    document.dispatchEvent(new CustomEvent('pt-side-change', {
      detail: { open: stack.length > 0, depth: stack.length, key: stack[stack.length - 1]?.key || null },
    }));
  }

  function renderSide() {
    if (!refs) return;
    const side = refs.side;
    if (!stack.length) {
      side.hidden = true;
      refs.app.classList.remove('side-open');
      const target = returnFocus;
      returnFocus = null;
      if (target && target.isConnected) target.focus({ preventScroll: true });
      emitSide();
      return;
    }
    side.hidden = false;
    side.tabIndex = -1;
    refs.app.classList.add('side-open');
    const entry = stack[stack.length - 1];
    const backLabel = stack.length > 1 ? '返回' : '关闭';
    side.innerHTML = `
      <header class="pt-side-head">
        <button class="pt-side-back" data-pt-side-back aria-label="${backLabel}">${ic.back}</button>
        <div class="pt-side-titles">
          <strong>${esc(entry.title)}</strong>
          <span>${esc(entry.subtitle || '')}</span>
        </div>
        <button class="pt-side-close" data-pt-side-close aria-label="关闭面板">${ic.close}</button>
      </header>
      <div class="pt-side-body"></div>`;
    side.querySelector('[data-pt-side-back]').addEventListener('click', popSide);
    side.querySelector('[data-pt-side-close]').addEventListener('click', closeSide);
    entry.render(side.querySelector('.pt-side-body'));
    requestAnimationFrame(() => {
      const focusTarget = side.querySelector('[data-pt-autofocus]');
      if (focusTarget) focusTarget.focus({ preventScroll: true });
      else side.focus({ preventScroll: true });
    });
    emitSide();
  }

  function pushSide(entry) {
    if (!stack.length) returnFocus = document.activeElement;
    stack.push(entry);
    renderSide();
  }

  function popSide() {
    stack.pop();
    renderSide();
  }

  function closeSide() {
    stack = [];
    renderSide();
  }

  function memberMessages(m) {
    const st = status(m);
    let closing = `正在处理「${m.role}」，当前第 ${m.turn} 轮。`;
    if (st.key === 'blocked') closing = '有一个审批需要你处理，处理后我继续。';
    if (st.key === 'submitted') closing = '本轮工作已完成，已提交，等待验收。';
    if (st.key === 'failed') closing = `本轮运行失败：${m.reason || '未知原因'}。需要重新派发。`;
    if (st.key === 'closed') closing = '本轮已结束。团队关闭后，成员会话只读。';
    return `
      <div class="pt-msg pt-msg-user"><div class="pt-bubble">把「${esc(m.role)}」这条线收一下，先给证据。</div></div>
      <div class="pt-msg pt-msg-assistant">
        <div class="pt-who"><span class="pt-avatar">${esc(m.name.slice(0, 1))}</span>${esc(m.name)}<span class="pt-model">${esc(m.kind === 'claude' ? 'Claude' : 'OMP')}</span></div>
        <p class="pt-prose">收到。我先核对自己的成员会话身份，再按 ${esc(m.key)} 的绑定关系处理。</p>
      </div>
      <div class="pt-toolrow">${ic.file}<span>读取 server/weeco-runs.ts</span><span class="pt-tool-result">完成</span></div>
      <div class="pt-msg pt-msg-assistant">
        <p class="pt-prose">${esc(closing)}</p>
      </div>`;
  }

  function memberComposer(m) {
    const st = status(m);
    const disabled = !m.canSend || state.closed;
    let placeholder = `给 ${m.name} 发消息…`;
    if (state.closed) placeholder = '团队已关闭，成员会话只读';
    else if (st.key === 'blocked') placeholder = '等待审批后可发送';
    else if (!m.canSend) placeholder = '这个成员当前不可发送';
    return `
      <div class="pt-member-composer-area">
        <div class="pt-composer pt-member-composer">
          <textarea rows="2" placeholder="${esc(placeholder)}" ${disabled ? 'disabled' : ''} aria-label="${esc(placeholder)}"></textarea>
          <div class="pt-composer-foot">
            <button class="pt-attach" aria-label="添加附件" ${disabled ? 'disabled' : ''}>${ic.clip}</button>
            <button class="pt-chip"><strong>DeepSeek-V4.1-Flash</strong></button>
            <button class="pt-chip">high</button>
            <span class="pt-grow"></span>
            <button class="pt-send" aria-label="发送" ${disabled ? 'disabled' : ''}>${ic.send}</button>
          </div>
        </div>
      </div>`;
  }

  function renderMember(el, m) {
    const bound = isBound(m);
    const approval = m.blocked ? `
      <div class="pt-approval">
        <h4>需要你批准</h4>
        <p>允许读取 <code>.weeco/runs</code> 下的 run.json，用于核对成员身份。</p>
        <div class="pt-approval-actions">
          <button class="primary" data-pt-allow>允许一次</button>
          <button data-pt-deny>拒绝</button>
        </div>
      </div>` : '';
    const note = state.closed
      ? `${ic.lock} 团队已关闭，成员会话只读`
      : !m.canSend
        ? `${ic.lock} 这个成员当前不可发送`
        : `${ic.lock} 发送会进入这个成员的原生会话`;
    el.innerHTML = `
      <div class="pt-member">
        <div class="pt-member-scroll">
          <div class="pt-member-meta">
            <span>${kindLabel(m.kind)}</span>
            <span class="pt-dot">·</span><span>第 ${m.turn} 轮</span>
            ${m.attempts > 1 ? `<span class="pt-dot">·</span><span>第 ${m.attempts} 次尝试</span>` : ''}
            ${bound && durationLabel(m) ? `<span class="pt-dot">·</span><span>${esc(durationLabel(m))}</span>` : ''}
          </div>
          ${memberMessages(m)}
          ${approval}
          <div class="pt-member-note">${note}</div>
        </div>
        ${memberComposer(m)}
      </div>`;
    const allow = el.querySelector('[data-pt-allow]');
    const deny = el.querySelector('[data-pt-deny]');
    if (allow) allow.addEventListener('click', () => { el.querySelector('.pt-approval')?.remove(); toast('已允许一次（原型演示）'); });
    if (deny) deny.addEventListener('click', () => { el.querySelector('.pt-approval')?.remove(); toast('已拒绝（原型演示）'); });
    const textarea = el.querySelector('textarea');
    const send = el.querySelector('.pt-send');
    if (textarea && send && !textarea.disabled) {
      const sync = () => { send.disabled = !textarea.value.trim(); };
      sync();
      textarea.addEventListener('input', sync);
      const submit = () => {
        const text = textarea.value.trim();
        if (!text) return;
        const bubble = document.createElement('div');
        bubble.className = 'pt-msg pt-msg-user';
        bubble.innerHTML = `<div class="pt-bubble"></div>`;
        bubble.querySelector('.pt-bubble').textContent = text;
        el.querySelector('.pt-member-scroll').appendChild(bubble);
        textarea.value = '';
        sync();
        toast('已发送到这个成员的会话（原型演示）');
      };
      send.addEventListener('click', submit);
      textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); }
      });
    }
  }

  function openMember(m) {
    if (!isBound(m)) {
      toast(m.identity === 'pane-only'
        ? '这个成员没有可绑定的会话：weeco 未记录成员会话'
        : '这个成员的会话已被另一个窗口占用，无法打开');
      return false;
    }
    const st = status(m);
    pushSide({
      key: `member:${m.key}`,
      title: `成员会话 · ${m.name}`,
      subtitle: `${m.role} · ${levelLabel(m.level)} · ${st.label}`,
      render: (el) => renderMember(el, m),
    });
    return true;
  }

  function topActions() {
    return `
      <button class="pt-icon-btn" aria-label="搜索">${ic.search}</button>
      <button class="pt-icon-btn active" aria-label="工具面板">${ic.panel}</button>
      <button class="pt-icon-btn" aria-label="终端">${ic.terminal}</button>
      <button class="pt-icon-btn" aria-label="更多">${ic.more}</button>`;
  }

  function demoTemplate() {
    return `
      <div class="pt-demo" data-pt-demo role="group" aria-label="原型控制">
        <span class="pt-demo-label">原型控制</span>
        <div class="pt-seg" role="group" aria-label="成员数量">
          <button data-pt-stress="0">14 人</button>
          <button data-pt-stress="1">40 人</button>
        </div>
        <label class="pt-demo-switch"><input type="checkbox" data-pt-closed> 团队已关闭</label>
        <button class="pt-demo-hide" data-pt-hide>隐藏</button>
      </div>`;
  }

  function syncDemo() {
    refs.demo.querySelectorAll('[data-pt-stress]').forEach((button) => {
      button.classList.toggle('on', (button.dataset.ptStress === '1') === state.stress);
      button.setAttribute('aria-pressed', String((button.dataset.ptStress === '1') === state.stress));
    });
    refs.demo.querySelector('[data-pt-closed]').checked = state.closed;
  }

  function setState(next) {
    if ('stress' in next) state.stress = Boolean(next.stress);
    if ('closed' in next) state.closed = Boolean(next.closed);
    syncDemo();
    closeSide();
    emitState();
  }

  function wireDemo() {
    refs.demo.querySelectorAll('[data-pt-stress]').forEach((button) => {
      button.addEventListener('click', () => setState({ stress: button.dataset.ptStress === '1' }));
    });
    refs.demo.querySelector('[data-pt-closed]').addEventListener('change', (event) => setState({ closed: event.target.checked }));
    refs.demo.querySelector('[data-pt-hide]').addEventListener('click', () => { refs.demo.hidden = true; });
    if (clean) refs.demo.hidden = true;
  }

  function mount() {
    if (refs) return api;
    const app = document.createElement('div');
    app.className = 'pt-app';
    app.innerHTML = `
      <aside class="pt-rail">
        <div class="pt-brand">
          <span class="pt-brand-mark">bh</span>
          <span class="pt-brand-name">Better <em>Herdr</em></span>
        </div>
        <button class="pt-new">${ic.plus}<span>新建会话</span><kbd>⌘N</kbd></button>
        <div class="pt-rail-heading"><span>项目</span><span>3 个运行中</span></div>
        <nav class="pt-rail-nav" aria-label="项目与会话">
          <div class="pt-project">
            <button class="pt-project-head">${ic.chevron}<span class="pt-project-name">会员增长与结算重构</span><span class="pt-project-count">2</span><span class="pt-project-more" role="button" aria-label="项目操作">${ic.more}</span></button>
            <div class="pt-sessions">
              <button class="pt-session active"><span class="pt-session-dot live"></span><span class="pt-session-name">weeco 负责人</span><span class="pt-session-state">运行中</span></button>
              <button class="pt-session"><span class="pt-session-dot"></span><span class="pt-session-name">团队原型</span><span class="pt-session-state">空闲</span></button>
            </div>
          </div>
          <div class="pt-project">
            <button class="pt-project-head">${ic.chevron}<span class="pt-project-name">支付重构</span><span class="pt-project-count">1</span><span class="pt-project-more" role="button" aria-label="项目操作">${ic.more}</span></button>
            <div class="pt-sessions">
              <button class="pt-session"><span class="pt-session-dot live"></span><span class="pt-session-name">退款对账</span><span class="pt-session-state">运行中</span></button>
            </div>
          </div>
          <div class="pt-project closed">
            <button class="pt-project-head">${ic.chevron}<span class="pt-project-name">文档站</span><span class="pt-project-count">0</span><span class="pt-project-more" role="button" aria-label="项目操作">${ic.more}</span></button>
            <div class="pt-sessions">
              <button class="pt-session"><span class="pt-session-dot"></span><span class="pt-session-name">首页改版</span><span class="pt-session-state">待验收</span></button>
            </div>
          </div>
        </nav>
        <div class="pt-rail-foot"><i></i><span>已连接 · 4310</span>${ic.gear}</div>
      </aside>
      <div class="pt-main">
        <header class="pt-topbar">
          <div class="pt-title-block">
            <h1>weeco 负责人</h1>
            <div class="pt-subline"><span>会员增长与结算重构</span><span>·</span><span class="pt-mono">main</span><span>·</span><span class="pt-mono">w4K:p1</span></div>
          </div>
          <div class="pt-topbar-slot"></div>
          <div class="pt-top-actions">${topActions()}</div>
        </header>
        <div class="pt-tabs">
          <button class="pt-tab active"><span class="pt-tab-mark">w</span>weeco 负责人</button>
          <button class="pt-tab"><span class="pt-tab-mark">团</span>团队原型</button>
          <button class="pt-tab add" aria-label="新建标签">+</button>
        </div>
        <div class="pt-body">
          <section class="pt-conversation" aria-label="负责人会话">
            <div class="pt-scroll">
              <div class="pt-thread"></div>
              <div class="pt-team-slot" data-pt-team-slot></div>
            </div>
            <div class="pt-composer-area">
              <div class="pt-composer-slot" data-pt-composer-slot></div>
              <div class="pt-composer">
                <textarea rows="2" placeholder="给 weeco 负责人 发消息…" aria-label="给 weeco 负责人发消息"></textarea>
                <div class="pt-composer-foot">
                  <button class="pt-attach" aria-label="添加附件">${ic.clip}</button>
                  <button class="pt-chip"><strong>DeepSeek-V4.1-Flash</strong></button>
                  <button class="pt-chip">high</button>
                  <span class="pt-grow"></span>
                  <button class="pt-send" aria-label="发送">${ic.send}</button>
                </div>
              </div>
            </div>
          </section>
          <aside class="pt-side" data-pt-side hidden aria-label="团队与成员面板"></aside>
        </div>
      </div>
      ${demoTemplate()}`;
    document.body.appendChild(app);

    refs = {
      app,
      demo: app.querySelector('[data-pt-demo]'),
      topbarSlot: app.querySelector('.pt-topbar-slot'),
      teamSlot: app.querySelector('[data-pt-team-slot]'),
      composerSlot: app.querySelector('[data-pt-composer-slot]'),
      thread: app.querySelector('.pt-thread'),
      side: app.querySelector('[data-pt-side]'),
    };

    refs.thread.innerHTML = F.leadMessages.map((message, index) => {
      if (message.role === 'user') {
        return `<div class="pt-msg pt-msg-user"><div class="pt-bubble">${esc(message.text)}</div></div>`;
      }
      return `
        <div class="pt-msg pt-msg-assistant">
          <div class="pt-who"><span class="pt-avatar">w</span>weeco 负责人<span class="pt-model">Claude</span></div>
          <p class="pt-prose">${esc(message.text)}</p>
        </div>`;
    }).join('') + `
      <div class="pt-toolrow">${ic.file}<span>weeco status · 团队与成员</span><span class="pt-tool-result">${ic.check} 已读取</span></div>`;

    wireDemo();
    syncDemo();

    const openKey = params.get('open');
    if (openKey) {
      const target = members().find((m) => m.key === openKey);
      if (target) openMember(target);
    }
    emitState();
    return api;
  }

  const api = {
    fixture: F,
    params,
    clean,
    mount,
    members,
    counts,
    groups,
    status,
    duration,
    durationLabel,
    memberMeta,
    levelLabel,
    isBound,
    getState,
    setState,
    onTeamState,
    openMember,
    pushSide,
    popSide,
    closeSide,
    toast,
    get refs() { return refs; },
  };
  window.PrototypeShell = api;
})();
