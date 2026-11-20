/* Prototype A · collapsible team card.
   The card is the last block of the lead conversation: it grows in place,
   scrolls internally, and delegates every member conversation to shell.openMember. */
(function () {
  'use strict';

  const shell = window.PrototypeShell.mount();
  const team = shell.fixture.team;
  const slot = shell.refs.teamSlot;
  let current = shell.getState();

  const ui = {
    open: false,
    query: '',
    filter: 'all',
    closedOpen: current.members.length <= 20,
    closedBySearch: false,
  };

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);

  const icon = {
    search: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3 3"/></svg>',
    chevron: '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>',
    lock: '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.3a2.5 2.5 0 0 1 5 0V7"/></svg>',
  };

  const card = document.createElement('section');
  card.className = 'tc';
  card.setAttribute('data-team-ui', '');
  card.setAttribute('aria-label', 'weeco 团队');
  card.innerHTML = `
    <button type="button" class="tc-toggle" aria-expanded="false" aria-controls="tc-body">
      <span class="tc-head-main">
        <span class="tc-kicker">团队</span>
        <span class="tc-title"></span>
        <span class="tc-total" data-tc-total></span>
      </span>
      <span class="tc-summary"></span>
      <span class="tc-latest"></span>
      <span class="tc-caret" aria-hidden="true">${icon.chevron}</span>
    </button>
    <div class="tc-body" id="tc-body" aria-hidden="true" inert>
      <div class="tc-body-inner">
        <div class="tc-toolbar">
          <label class="tc-search">
            <span class="tc-search-icon" aria-hidden="true">${icon.search}</span>
            <input type="search" placeholder="搜索成员或角色" aria-label="搜索成员或角色" autocomplete="off" spellcheck="false">
          </label>
          <div class="tc-filters" role="group" aria-label="成员筛选">
            <button type="button" class="tc-filter" data-filter="all" aria-pressed="true">全部</button>
            <button type="button" class="tc-filter" data-filter="attention" aria-pressed="false">需处理</button>
            <button type="button" class="tc-filter" data-filter="running" aria-pressed="false">进行中</button>
            <button type="button" class="tc-filter" data-filter="submitted" aria-pressed="false">待验收</button>
          </div>
          <span class="tc-result" aria-live="polite"></span>
        </div>
        <div class="tc-banner" hidden>${icon.lock}<span>团队已关闭，成员会话只读，成员发送已停用</span></div>
        <div class="tc-list" role="region" aria-label="团队成员列表"></div>
      </div>
    </div>`;
  slot.appendChild(card);

  const toggle = card.querySelector('.tc-toggle');
  const body = card.querySelector('.tc-body');
  const titleEl = card.querySelector('.tc-title');
  const totalEl = card.querySelector('.tc-total');
  const summaryEl = card.querySelector('.tc-summary');
  const latestEl = card.querySelector('.tc-latest');
  const banner = card.querySelector('.tc-banner');
  const list = card.querySelector('.tc-list');
  const input = card.querySelector('.tc-search input');
  const resultEl = card.querySelector('.tc-result');
  const filters = [...card.querySelectorAll('.tc-filter')];

  const bound = (member) => shell.isBound(member);

  function timeOf(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  /* One group per member: blocked and failed members belong to 需要你处理,
     never duplicated into their protocol state's group. */
  function buildGroups(source) {
    return [
      { key: 'attention', label: '需要你处理', members: source.filter((m) => bound(m) && (m.blocked || m.state === 'failed')) },
      { key: 'running', label: '进行中', members: source.filter((m) => bound(m) && m.state === 'running' && !m.blocked) },
      { key: 'submitted', label: '已提交 · 等待验收', members: source.filter((m) => bound(m) && m.state === 'submitted' && !m.blocked) },
      { key: 'closed', label: '已结束', members: source.filter((m) => bound(m) && m.state === 'closed' && !m.blocked) },
      { key: 'unbound', label: '未绑定', members: source.filter((m) => !bound(m)) },
    ].filter((group) => group.members.length);
  }

  function summaryHtml(state) {
    const counts = state.counts;
    if (state.closed) {
      const parts = [`<span class="tc-stat"><b>${counts.closed}</b> 已结束</span>`];
      if (counts.unbound) parts.push(`<span class="tc-stat"><b>${counts.unbound}</b> 未绑定</span>`);
      return `<span class="tc-ro">${icon.lock}只读</span><span class="tc-sep">·</span>${parts.join('<span class="tc-sep">·</span>')}`;
    }
    const parts = [`<span class="tc-stat"><b>${counts.running}</b> 进行中</span>`];
    if (counts.blocked) parts.push(`<span class="tc-stat tc-warn"><i class="tc-pip"></i><b>${counts.blocked}</b> 待批</span>`);
    if (counts.submitted) parts.push(`<span class="tc-stat"><b>${counts.submitted}</b> 待验收</span>`);
    if (counts.failed) parts.push(`<span class="tc-stat tc-bad"><i class="tc-pip"></i><b>${counts.failed}</b> 失败</span>`);
    return parts.join('<span class="tc-sep">·</span>');
  }

  function latestHtml(state) {
    if (state.closed) return '<span class="tc-inline-ro">团队已关闭 · 只读</span>';
    const source = state.members.filter(bound);
    const blocked = source.filter((m) => m.blocked);
    const failed = source.filter((m) => m.state === 'failed');
    const bits = [];
    if (blocked.length) {
      const who = blocked.length > 2 ? `${blocked.length} 人` : `${esc(blocked[0].name)}${blocked.length > 1 ? '等' : ''}`;
      bits.push(`<span class="tc-inline-warn">${who}待你批准</span>`);
    }
    if (failed.length) {
      const who = failed.length > 2 ? `${failed.length} 人` : `${esc(failed[0].name)}${failed.length > 1 ? '等' : ''}`;
      bits.push(`<span class="tc-inline-bad">${who}运行失败</span>`);
    }
    if (bits.length) return bits.join('<span class="tc-sep">·</span>');
    const running = source.filter((m) => m.state === 'running' && !m.blocked);
    if (running.length) return `${running.length} 名成员运行中`;
    const submitted = source.filter((m) => m.state === 'submitted');
    if (submitted.length) return `${submitted.length} 份提交待验收`;
    return `最近更新 ${timeOf(team.updatedAt)}`;
  }

  function headerLabel(state) {
    const counts = state.counts;
    const summary = state.closed
      ? `团队已关闭，只读，${counts.closed} 已结束${counts.unbound ? `，${counts.unbound} 未绑定` : ''}`
      : `${counts.running} 进行中，${counts.blocked} 待批，${counts.submitted} 待验收${counts.failed ? `，${counts.failed} 失败` : ''}`;
    return `团队：${team.title}，共 ${counts.total} 名成员，${summary}。${ui.open ? '收起详情' : '展开详情'}`;
  }

  function renderShell() {
    titleEl.textContent = team.title;
    titleEl.title = team.title;
    totalEl.textContent = `${current.counts.total} 人`;
    summaryEl.innerHTML = summaryHtml(current);
    latestEl.innerHTML = latestHtml(current);
    banner.hidden = !current.closed;
    card.classList.toggle('is-closed', current.closed);
    toggle.setAttribute('aria-label', headerLabel(current));
  }

  function markMatch(text, query) {
    if (!query) return esc(text);
    const index = text.toLowerCase().indexOf(query);
    if (index < 0) return esc(text);
    return `${esc(text.slice(0, index))}<mark class="tc-hit">${esc(text.slice(index, index + query.length))}</mark>${esc(text.slice(index + query.length))}`;
  }

  function matches(member, query) {
    return `${member.name} ${member.role} ${member.key}`.toLowerCase().includes(query);
  }

  function shortReason(member) {
    if (member.identity === 'pane-only') return 'weeco 未记录该成员的会话';
    if (member.identity === 'mismatch') return '成员会话已被其他窗口占用';
    return member.reason || '没有可绑定的原生会话';
  }

  function rowHtml(member, query) {
    const status = shell.status(member);
    const isBound = bound(member);
    const duration = shell.durationLabel(member);
    const note = !isBound
      ? shortReason(member)
      : member.blocked
        ? '等待你批准后继续'
        : member.state === 'failed'
          ? (member.reason || '运行失败，需要重新派发')
          : '';
    const noteTone = !isBound ? 'unbound' : member.blocked ? 'blocked' : member.state === 'failed' ? 'failed' : '';
    const aria = [member.name, member.role, status.label];
    if (duration) aria.push(duration);
    if (!isBound) aria.push('不可打开', note || member.reason || '未绑定');
    else if (note) aria.push(note);
    const title = !isBound ? `未绑定：${member.reason || '无法打开'}` : `打开 ${member.name} 的成员会话`;

    return `<button type="button" class="tc-row" data-member="${esc(member.key)}" data-state="${status.key}"
      aria-label="${esc(aria.join('，'))}" title="${esc(title)}"${isBound ? '' : ' data-unbound="true"'}>
      <span class="tc-mark" aria-hidden="true">${esc(member.name.slice(0, 1))}</span>
      <span class="tc-row-main">
        <span class="tc-name">${markMatch(member.name, query)}</span>
        <span class="tc-meta">
          <span class="tc-role">${markMatch(member.role, query)}</span>${duration ? `<span class="tc-meta-sep" aria-hidden="true">·</span><span class="tc-time">${esc(duration)}</span>` : ''}
        </span>
        ${note ? `<span class="tc-note is-${noteTone}">${esc(note)}</span>` : ''}
      </span>
      <span class="tc-state is-${status.key}" aria-hidden="true"><i></i>${status.label}</span>
    </button>`;
  }

  function groupHtml(group, query) {
    const collapsible = group.key === 'closed';
    const collapsed = collapsible && !ui.closedOpen;
    const head = collapsible
      ? `<button type="button" class="tc-group-head tc-group-toggle" data-group-toggle aria-expanded="${!collapsed}" aria-controls="tc-group-closed">
          <span class="tc-caret-sm" aria-hidden="true">${icon.chevron}</span>
          <span class="tc-group-label">${group.label}</span>
          <span class="tc-group-count">${group.members.length}</span>
        </button>`
      : `<div class="tc-group-head">
          <span class="tc-group-label">${group.label}</span>
          <span class="tc-group-count">${group.members.length}</span>
        </div>`;
    return `<section class="tc-group" data-group="${group.key}" aria-label="${group.label}">
      ${head}
      <div class="tc-rows" id="tc-group-${group.key}"${collapsed ? ' hidden' : ''}>${group.members.map((m) => rowHtml(m, query)).join('')}</div>
    </section>`;
  }

  function syncOverflowCue() {
    const more = ui.open && list.scrollHeight - list.scrollTop - list.clientHeight > 2;
    card.classList.toggle('has-more', more);
  }

  function renderList(options = {}) {
    const query = ui.query.trim().toLowerCase();
    let groups = buildGroups(current.members);
    if (ui.filter !== 'all') groups = groups.filter((group) => group.key === ui.filter);
    if (query) {
      groups = groups
        .map((group) => ({ ...group, members: group.members.filter((m) => matches(m, query)) }))
        .filter((group) => group.members.length);
    }
    const visible = groups.reduce((total, group) => total + group.members.length, 0);
    resultEl.textContent = query
      ? (visible ? `找到 ${visible} 名成员` : '没有匹配的成员')
      : '';

    const previousTop = list.scrollTop;
    if (!groups.length) {
      list.innerHTML = `<div class="tc-empty"><p>没有匹配的成员</p><button type="button" class="tc-clear" data-clear>清除搜索与筛选</button></div>`;
      list.querySelector('[data-clear]').addEventListener('click', clearFilters);
      list.scrollTop = 0;
      syncOverflowCue();
      return;
    }

    list.innerHTML = groups.map((group) => groupHtml(group, query)).join('');
    wireList();
    list.scrollTop = options.scrollToFirst ? 0 : previousTop;

    if (options.scrollToFirst) {
      const first = list.querySelector('.tc-row');
      if (first) {
        const listRect = list.getBoundingClientRect();
        const rowRect = first.getBoundingClientRect();
        if (rowRect.top < listRect.top || rowRect.bottom > listRect.bottom) {
          list.scrollTop += rowRect.top - listRect.top - 34;
        }
      }
    }
    syncOverflowCue();
  }

  function wireList() {
    list.querySelectorAll('.tc-row').forEach((row) => {
      row.addEventListener('click', () => openRow(row.dataset.member));
    });
    const groupToggle = list.querySelector('[data-group-toggle]');
    if (groupToggle) {
      groupToggle.addEventListener('click', () => {
        ui.closedOpen = !ui.closedOpen;
        ui.closedBySearch = false;
        renderList();
        const next = list.querySelector('[data-group-toggle]');
        if (next) next.focus();
      });
    }
  }

  function openRow(key) {
    const member = current.members.find((m) => m.key === key);
    if (!member) return;
    if (!bound(member)) {
      shell.toast(`无法打开 ${member.name}：${member.reason || '没有可绑定的会话'}`);
      return;
    }
    shell.openMember(member);
  }

  function clearFilters() {
    ui.query = '';
    ui.filter = 'all';
    ui.closedOpen = current.members.length <= 20;
    ui.closedBySearch = false;
    input.value = '';
    filters.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.filter === 'all')));
    renderList({ scrollToFirst: true });
    input.focus();
  }

  function pinToBottom(scroller) {
    if (!scroller) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    const until = performance.now() + 240;
    const step = (now) => {
      scroller.scrollTop = scroller.scrollHeight;
      if (now < until) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function setOpen(open, focusToggle) {
    if (ui.open === open) return;
    const scroller = card.closest('.pt-scroll');
    const nearBottom = scroller
      ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120
      : false;
    ui.open = open;
    card.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));

    if (open) {
      body.inert = false;
      body.removeAttribute('aria-hidden');
      renderList();
      if (nearBottom) pinToBottom(scroller);
    } else {
      if (focusToggle) toggle.focus();
      body.inert = true;
      body.setAttribute('aria-hidden', 'true');
    }
    syncOverflowCue();
    toggle.setAttribute('aria-label', headerLabel(current));
  }

  list.addEventListener('scroll', syncOverflowCue);

  toggle.addEventListener('click', () => setOpen(!ui.open, false));

  input.addEventListener('input', () => {
    ui.query = input.value;
    const query = ui.query.trim().toLowerCase();
    if (!query) {
      if (ui.closedBySearch) {
        ui.closedOpen = current.members.length <= 20;
        ui.closedBySearch = false;
      }
    } else {
      const closed = buildGroups(current.members).find((group) => group.key === 'closed');
      if (closed && closed.members.some((m) => matches(m, query)) && !ui.closedOpen) {
        ui.closedOpen = true;
        ui.closedBySearch = true;
      }
    }
    renderList({ scrollToFirst: Boolean(query) });
  });

  filters.forEach((button) => {
    button.addEventListener('click', () => {
      ui.filter = button.dataset.filter;
      filters.forEach((item) => item.setAttribute('aria-pressed', String(item.dataset.filter === ui.filter)));
      renderList();
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !ui.open) return;
    if (!card.contains(document.activeElement)) return;
    event.preventDefault();
    setOpen(false, true);
  });

  shell.onTeamState((state) => {
    const reset = state.closed !== current.closed || state.members.length !== current.members.length;
    current = state;
    if (reset) {
      ui.query = '';
      ui.filter = 'all';
      ui.closedOpen = state.members.length <= 20;
      ui.closedBySearch = false;
      input.value = '';
      filters.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.filter === 'all')));
    }
    renderShell();
    renderList({ scrollToFirst: reset });
  });

  renderShell();
  renderList();

  // The card is the newest item in the conversation; on short viewports the
  // shell starts at the top, so bring the card's bottom edge into view once.
  requestAnimationFrame(() => {
    const scroller = card.closest('.pt-scroll');
    if (!scroller) return;
    const cardRect = card.getBoundingClientRect();
    const scrollRect = scroller.getBoundingClientRect();
    if (cardRect.bottom > scrollRect.bottom + 1) scroller.scrollTop = scroller.scrollHeight;
  });
})();
