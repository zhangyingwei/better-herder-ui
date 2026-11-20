/* Direction B · the topbar entry opens the team view in the shared right rail;
   picking a member pushes that member's conversation on top of the same rail. */
(function () {
  'use strict';

  const shell = window.PrototypeShell.mount();
  const F = window.TEAM_FIXTURE;

  const GROUP_LABEL = {
    attention: '需要你处理',
    running: '进行中',
    submitted: '已提交 · 等待验收',
    closed: '已结束',
    unbound: '未绑定',
  };

  /* Survives the rail re-render that happens when the member layer is popped. */
  const ui = {
    query: '',
    filter: 'all',
    closedOpen: null, // null = follow the state (closed for a live team)
    lastOpened: null,
    scrollTop: 0,
  };
  let side = { open: false, key: null };

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  const ic = {
    search: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3 3"/></svg>',
    clear: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
    chevron: (cls) => `<span class="${cls}" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m3 6 5 5 5-5"/></svg></span>`,
    lock: '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.3a2.5 2.5 0 0 1 5 0V7"/></svg>',
  };

  /* ── Topbar entry ─────────────────────────────────────────── */
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.className = 'tb-entry';
  entry.innerHTML = `
    <span class="tb-entry-dot" aria-hidden="true"></span>
    <span class="tb-entry-label">团队</span>
    <span class="tb-entry-count" data-tb-entry-count></span>
    <span class="tb-entry-meta" data-tb-entry-meta></span>`;
  shell.refs.topbarSlot.appendChild(entry);
  entry.addEventListener('click', openTeam);

  function summaryText(figures, closed) {
    if (closed) return '已关闭 · 只读';
    const parts = [`${figures.running} 进行中`];
    if (figures.blocked) parts.push(`${figures.blocked} 待批`);
    if (figures.failed) parts.push(`${figures.failed} 失败`);
    return parts.join(' · ');
  }

  function updateEntry() {
    const state = shell.getState();
    const figures = breakdown(partition(state.members));
    entry.querySelector('[data-tb-entry-count]').textContent = String(state.counts.total);
    entry.querySelector('[data-tb-entry-meta]').textContent = summaryText(figures, state.closed);
    entry.classList.toggle('is-closed', state.closed);
    entry.classList.toggle('is-attention', !state.closed && figures.attention > 0);
    entry.setAttribute('aria-expanded', String(side.open));
    entry.title = state.closed
      ? `团队 ${state.counts.total} 人 · 团队已关闭，只读`
      : `团队 ${state.counts.total} 人 · ${summaryText(figures, false)}`;
    entry.setAttribute('aria-label', state.closed
      ? `团队 ${state.counts.total} 人，团队已关闭，只读。打开团队视图`
      : `团队 ${state.counts.total} 人，${figures.running} 进行中，${figures.blocked} 等待审批，${figures.failed} 运行失败。打开团队视图`);
  }

  function openTeam() {
    if (side.open && side.key === 'team') {
      shell.closeSide();
      return;
    }
    if (side.open) shell.closeSide();
    const { counts } = shell.getState();
    shell.pushSide({
      key: 'team',
      title: '团队',
      subtitle: `${F.team.title} · ${counts.total} 人`,
      render: renderTeam,
    });
  }

  /* ── Team view ────────────────────────────────────────────── */
  /* Strict partition: every member lands in exactly one group, so the list
     never repeats a row and the counts add up. The shared shell groups by
     predicate instead, which double-counts a blocked member that also has a
     terminal state. */
  function partition(members) {
    const bound = members.filter(shell.isBound);
    return {
      attention: bound.filter((m) => m.blocked || m.state === 'failed'),
      running: bound.filter((m) => m.state === 'running' && !m.blocked),
      submitted: bound.filter((m) => m.state === 'submitted' && !m.blocked),
      closed: bound.filter((m) => m.state === 'closed' && !m.blocked),
      unbound: members.filter((m) => !shell.isBound(m)),
    };
  }

  /* Additive view of the strict partition: running excludes blocked members,
     and attention splits into waiting-for-approval and failed. The numbers
     never overlap, so entry, overview and filters can share them. */
  function breakdown(byKey) {
    const attention = byKey.attention;
    const failed = attention.filter((m) => m.state === 'failed').length;
    return {
      attention: attention.length,
      blocked: attention.length - failed,
      failed,
      running: byKey.running.length,
      submitted: byKey.submitted.length,
    };
  }

  function stat(value, label, tone, title) {
    return `<div class="tb-stat${tone ? ` ${tone}` : ''}"${title ? ` title="${esc(title)}"` : ''}><strong>${value}</strong><span>${label}</span></div>`;
  }

  function summaryHtml(state, byKey) {
    const figures = breakdown(byKey);
    if (state.closed) {
      return `
        <div class="tb-closed" role="note">
          <span class="tb-closed-ic" aria-hidden="true">${ic.lock}</span>
          <div>
            <strong>已关闭 · 只读</strong>
            <span class="tb-closed-hint">团队成员会话只能查看，不能再发送。</span>
          </div>
        </div>
        <div class="tb-stats" role="group" aria-label="团队概览">
          ${stat(state.counts.total, '成员')}
          ${stat(state.counts.closed, '已结束')}
          ${stat(state.counts.unbound, '未绑定', 'is-zero')}
        </div>`;
    }
    return `
      <div class="tb-stats" role="group" aria-label="团队概览">
        ${stat(state.counts.total, '成员')}
        ${stat(figures.attention, '需要处理', figures.attention ? 'is-warn' : 'is-zero', `等待审批 ${figures.blocked} · 运行失败 ${figures.failed}，与进行中不重叠`)}
        ${stat(figures.running, '进行中', 'is-run', '不含等待审批的成员')}
        ${stat(figures.submitted, '待验收', '', '已提交，等待验收；不含等待审批的成员')}
      </div>`;
  }

  function filtersHtml(state, byKey) {
    const defs = [
      ['all', '全部', state.counts.total],
      ['attention', '需要处理', byKey.attention.length],
      ['running', '进行中', byKey.running.length],
      ['submitted', '待验收', byKey.submitted.length],
      ['closed', '已结束', byKey.closed.length],
    ];
    return defs.map(([key, label, count]) => {
      const pressed = ui.filter === key;
      const disabled = key !== 'all' && count === 0 && !pressed;
      const hint = key === 'running' ? ' title="不含等待审批的成员"' : key === 'attention' ? ' title="等待审批 + 运行失败"' : '';
      return `<button type="button" class="tb-filter" data-tb-filter="${key}" aria-pressed="${pressed}"${disabled ? ' disabled' : ''}${hint}><span>${label}</span><span class="tb-filter-n">${count}</span></button>`;
    }).join('');
  }

  function rowHtml(member, hidden) {
    const status = shell.status(member);
    const bound = shell.isBound(member);
    const duration = bound ? shell.durationLabel(member) : '';
    const level = shell.levelLabel(member.level);
    const failure = status.key === 'failed' ? (member.reason || '运行失败') : '';
    const reason = bound ? failure : (member.reason || '没有可绑定的成员会话');
    const secondary = bound ? (failure || member.role) : reason;
    const aria = [
      member.name,
      status.label,
      member.role,
      level ? `级别 ${level}` : '',
      duration,
      bound ? '打开成员会话' : `不可打开：${reason}`,
    ].filter(Boolean).join('，');
    const tone = bound ? (failure ? ' is-failure' : '') : ' is-reason';
    return `<button type="button" class="tb-row" data-member="${esc(member.key)}" data-state="${status.key}" aria-label="${esc(aria)}" title="${esc(bound ? `打开 ${member.name} 的成员会话` : reason)}"${bound ? '' : ' data-unbound="true"'}${hidden ? ' hidden' : ''}>
      <span class="tb-row-mark" aria-hidden="true">${esc(member.name.slice(0, 1))}</span>
      <span class="tb-row-main">
        <span class="tb-row-name">${esc(member.name)}</span>
        <span class="tb-row-role${tone}">${bound ? '' : ic.lock}${esc(secondary)}</span>
      </span>
      <span class="tb-row-side">
        <span class="tb-state is-${status.key}"><i aria-hidden="true"></i>${esc(status.label)}</span>
        ${duration ? `<span class="tb-row-time">${esc(duration)}</span>` : ''}
      </span>
    </button>`;
  }

  function renderTeam(bodyEl) {
    const state = shell.getState();
    const byKey = partition(state.members);

    bodyEl.innerHTML = `
      <div class="tb-team" data-team-ui>
        <div class="tb-summary">${summaryHtml(state, byKey)}</div>
        <div class="tb-tools">
          <div class="tb-search">
            <span class="tb-search-ic" aria-hidden="true">${ic.search}</span>
            <input type="search" data-tb-search value="${esc(ui.query)}" placeholder="搜索成员或角色" aria-label="搜索团队成员" autocomplete="off" spellcheck="false" enterkeyhint="search">
            <button type="button" class="tb-search-clear" data-tb-clear aria-label="清空搜索"${ui.query ? '' : ' hidden'}>${ic.clear}</button>
          </div>
          <div class="tb-filters" role="group" aria-label="按状态筛选">${filtersHtml(state, byKey)}</div>
        </div>
        <div class="tb-scroll" data-tb-scroll><div class="tb-list" data-tb-list></div></div>
      </div>`;

    const root = bodyEl.querySelector('[data-team-ui]');
    const listEl = root.querySelector('[data-tb-list]');
    const scrollEl = root.querySelector('[data-tb-scroll]');
    const input = root.querySelector('[data-tb-search]');

    root.addEventListener('click', (event) => onClick(event, root));
    input.addEventListener('input', () => {
      ui.query = input.value;
      ui.lastOpened = null;
      ui.scrollTop = 0;
      root.querySelector('[data-tb-clear]').hidden = !ui.query;
      renderList(root.querySelector('[data-tb-list]'), root.querySelector('[data-tb-scroll]'), { jump: Boolean(ui.query.trim()) });
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown') return;
      const first = root.querySelector('.tb-group:not([hidden]) .tb-rows:not([hidden]) .tb-row:not([hidden])');
      if (!first) return;
      event.preventDefault();
      first.focus();
    });
    scrollEl.addEventListener('scroll', () => { ui.scrollTop = scrollEl.scrollTop; }, { passive: true });

    renderList(listEl, scrollEl);
    const last = ui.lastOpened && listEl.querySelector(`[data-member="${esc(ui.lastOpened)}"]`);
    if (last && !last.hidden && !last.closest('[hidden]')) last.setAttribute('data-pt-autofocus', '');
    else if (window.matchMedia('(min-width: 960px)').matches) input.setAttribute('data-pt-autofocus', '');
  }

  function renderList(listEl, scrollEl, opts) {
    const state = shell.getState();
    const byKey = partition(state.members);
    const query = ui.query.trim().toLowerCase();
    const matches = (m) => !query || `${m.name} ${m.role} ${m.key}`.toLowerCase().includes(query);

    const closedMembers = byKey.closed;
    const lastInClosed = Boolean(ui.lastOpened && closedMembers.some((m) => m.key === ui.lastOpened));
    /* Small teams open the finished group so all six states are in the list
       without a click; large teams keep it folded. Threshold follows the
       member count, never the demo's 14. */
    const openByDefault = state.closed || state.counts.total <= 20;
    const closedOpen = ui.filter === 'closed' || lastInClosed || (query && closedMembers.some(matches))
      ? true
      : ui.closedOpen === null ? openByDefault : ui.closedOpen;

    const order = ['attention', 'running', 'submitted', 'closed', 'unbound'];
    let matchedActive = 0;
    let html = '';

    order.forEach((key) => {
      const list = byKey[key];
      const hits = list.filter(matches);
      const active = ui.filter === 'all' || ui.filter === key;
      if (active) matchedActive += hits.length;
      const collapsed = key === 'closed' && !closedOpen;
      const sectionHidden = !active || hits.length === 0;
      const head = key === 'closed'
        ? `<button type="button" class="tb-group-head is-toggle" data-tb-group="closed" aria-expanded="${String(!collapsed)}" aria-controls="tb-group-closed">
             <span>${GROUP_LABEL[key]}</span><span class="tb-group-count">${hits.length}</span>${ic.chevron('tb-group-chev')}
           </button>`
        : `<div class="tb-group-head"><span>${GROUP_LABEL[key]}</span><span class="tb-group-count">${hits.length}</span></div>`;
      html += `<section class="tb-group" data-group="${key}"${sectionHidden ? ' hidden' : ''}>
        ${head}
        <div class="tb-rows" id="tb-group-${key}"${collapsed ? ' hidden' : ''}>${list.map((m) => rowHtml(m, !matches(m))).join('')}</div>
      </section>`;
    });

    if (!matchedActive) {
      html = `<div class="tb-empty" role="status">
        <strong>${query ? `没有匹配「${esc(ui.query.trim())}」的成员` : '这一组还没有成员'}</strong>
        <span>${query ? '换个姓名或角色关键词。' : '换个筛选条件试试。'}</span>
        <button type="button" data-tb-reset>${query ? '清空搜索' : '查看全部'}</button>
      </div>` + html;
    }

    listEl.innerHTML = html;

    if (opts && opts.jump) {
      const first = listEl.querySelector('.tb-group:not([hidden]) .tb-rows:not([hidden]) .tb-row:not([hidden])');
      scrollEl.scrollTop = 0;
      if (first) first.scrollIntoView({ block: 'center' });
    } else {
      scrollEl.scrollTop = ui.scrollTop;
    }
  }

  /* ── Events inside the team view ──────────────────────────── */
  function onClick(event, root) {
    const clear = event.target.closest('[data-tb-clear]');
    if (clear) {
      ui.query = '';
      ui.lastOpened = null;
      ui.scrollTop = 0;
      const input = root.querySelector('[data-tb-search]');
      input.value = '';
      clear.hidden = true;
      renderList(root.querySelector('[data-tb-list]'), root.querySelector('[data-tb-scroll]'));
      input.focus();
      return;
    }

    const reset = event.target.closest('[data-tb-reset]');
    if (reset) {
      ui.query = '';
      ui.filter = 'all';
      ui.lastOpened = null;
      ui.scrollTop = 0;
      const input = root.querySelector('[data-tb-search]');
      input.value = '';
      root.querySelector('[data-tb-clear]').hidden = true;
      syncFilters(root);
      renderList(root.querySelector('[data-tb-list]'), root.querySelector('[data-tb-scroll]'));
      input.focus();
      return;
    }

    const toggle = event.target.closest('[data-tb-group]');
    if (toggle) {
      /* An explicit collapse/expand wins over the "reveal the row we came
         from" rule, otherwise a member opened from the finished group would
         pin the group open forever. */
      ui.lastOpened = null;
      ui.closedOpen = toggle.getAttribute('aria-expanded') !== 'true';
      const scrollEl = root.querySelector('[data-tb-scroll]');
      renderList(root.querySelector('[data-tb-list]'), scrollEl);
      const head = root.querySelector('[data-tb-group="closed"]');
      if (head) head.focus({ preventScroll: true });
      return;
    }

    const chip = event.target.closest('[data-tb-filter]');
    if (chip && !chip.disabled) {
      ui.filter = chip.dataset.tbFilter;
      ui.lastOpened = null;
      if (ui.filter === 'closed') ui.closedOpen = true;
      ui.scrollTop = 0;
      syncFilters(root);
      renderList(root.querySelector('[data-tb-list]'), root.querySelector('[data-tb-scroll]'));
      return;
    }

    const row = event.target.closest('[data-member]');
    if (row) openRow(row.dataset.member);
  }

  function syncFilters(root) {
    root.querySelectorAll('[data-tb-filter]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.tbFilter === ui.filter));
    });
  }

  function openRow(key) {
    const state = shell.getState();
    const member = state.members.find((m) => m.key === key);
    if (!member) return;
    if (!shell.isBound(member)) {
      shell.toast(member.reason || '这个成员没有可绑定的会话，无法打开');
      return;
    }
    ui.lastOpened = key;
    shell.openMember(member);
  }

  /* ── Rail lifecycle, Esc, focus ───────────────────────────── */
  document.addEventListener('pt-side-change', (event) => {
    side = event.detail;
    if (!side.open) {
      ui.query = '';
      ui.filter = 'all';
      ui.closedOpen = null;
      ui.lastOpened = null;
      ui.scrollTop = 0;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        const inSide = active && active.closest && active.closest('.pt-side');
        if (!active || active === document.body || inSide) entry.focus({ preventScroll: true });
      });
    }
    updateEntry();
  });

  /* Esc leaves the whole rail in one step, then the shell restores focus to
     the entry. The shell's own Esc handler pops a single layer, so intercept
     the key before it. */
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !side.open) return;
    event.preventDefault();
    event.stopPropagation();
    shell.closeSide();
  }, true);

  shell.onTeamState(() => updateEntry());
  updateEntry();
})();
