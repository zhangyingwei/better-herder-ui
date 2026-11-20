/* C · 概览胶囊 + 成员浮层
   Data and member-session opening stay in the shared shell; this file only
   builds the pill, the desktop popover and the mobile sheet. */
(function () {
  const shell = window.PrototypeShell;
  const F = shell.fixture;

  shell.mount();
  const slot = shell.refs.composerSlot;

  const mq = window.matchMedia('(max-width: 959px)');
  const isMobile = () => mq.matches;

  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);

  const icons = {
    chevronUp: '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 10 5-5 5 5"/></svg>',
    chevronDown: '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>',
    lock: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5.3a2.5 2.5 0 0 1 5 0V7"/></svg>',
    close: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
    search: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3 3"/></svg>',
  };

  let current = shell.getState();
  let open = false;
  let mode = 'all';
  let query = '';
  let endedOpen = false;
  let lastClosedAt = 0;

  /* ── Pill ───────────────────────────────────────────────────── */
  const wrap = document.createElement('div');
  wrap.className = 'c-pill-wrap';
  wrap.setAttribute('data-team-ui', '');
  wrap.innerHTML = '<button type="button" class="c-pill" id="c-pill" aria-haspopup="dialog" aria-expanded="false" aria-controls="c-overlay"></button>';
  slot.appendChild(wrap);
  const pill = wrap.querySelector('.c-pill');

  /* ── Overlay root (popover on desktop, sheet on mobile) ─────── */
  const overlay = document.createElement('div');
  overlay.className = 'c-overlay';
  overlay.id = 'c-overlay';
  overlay.hidden = true;
  overlay.setAttribute('data-team-ui', '');
  overlay.innerHTML = `
    <div class="c-scrim" data-c-scrim></div>
    <div class="c-pop" role="dialog" aria-modal="false" aria-labelledby="c-pop-title" aria-describedby="c-head-meta"></div>`;
  document.body.appendChild(overlay);
  const pop = overlay.querySelector('.c-pop');

  const initial = (m) => (/^member-/.test(m.key) ? m.name.slice(-2) : m.name.slice(0, 1));
  const GROUP_LABELS = {
    attention: '需要你处理',
    running: '进行中',
    submitted: '已提交 · 等待验收',
    closed: '已结束',
    unbound: '未绑定',
  };

  /* One row per member. The shell's groups overlap when a member is blocked
     and submitted at the same time, so earlier groups win: a blocked member is
     handled in "需要你处理" and never repeated below. */
  function groupsOf(list) {
    const seen = new Set();
    const take = (predicate) => list.filter((m) => {
      if (seen.has(m.key) || !predicate(m)) return false;
      seen.add(m.key);
      return true;
    });
    return [
      { key: 'attention', members: take((m) => shell.isBound(m) && (m.blocked || m.state === 'failed')) },
      { key: 'running', members: take((m) => shell.isBound(m) && m.state === 'running') },
      { key: 'submitted', members: take((m) => shell.isBound(m) && m.state === 'submitted') },
      { key: 'closed', members: take((m) => shell.isBound(m) && m.state === 'closed') },
      { key: 'unbound', members: take((m) => !shell.isBound(m)) },
    ]
      .filter((group) => group.members.length)
      .map((group) => ({ ...group, label: GROUP_LABELS[group.key] }));
  }

  const model = () => ({ groups: groupsOf(current.members) });

  function renderPill() {
    const { counts, closed, members } = current;
    const running = members
      .filter((m) => shell.isBound(m) && m.state === 'running')
      .sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || '')));

    if (closed) {
      pill.dataset.closed = 'true';
      pill.innerHTML = `
        <span class="c-pill-lock">${icons.lock}</span>
        <span class="c-pill-title">团队</span>
        <span class="c-pill-meta">· 已关闭</span>
        <span class="c-pill-chev">${icons.chevronUp}</span>`;
      pill.setAttribute('aria-label', `团队已关闭，${counts.total} 名成员，只读，展开团队`);
      pill.title = '团队已关闭，成员会话只读';
    } else {
      pill.dataset.closed = 'false';
      const stack = running.slice(0, 3).map((m) => {
        const st = shell.status(m);
        return `<span class="c-mini" data-tone="${st.tone}" aria-hidden="true">${esc(initial(m))}</span>`;
      }).join('');
      const { groups } = model();
      const groupSize = (key) => (groups.find((g) => g.key === key) || { members: [] }).members.length;
      const items = [];
      if (groupSize('running')) items.push(`<span class="c-pill-item">${groupSize('running')} 进行中</span>`);
      if (counts.blocked) items.push(`<span class="c-pill-item c-pill-blocked"><b>${counts.blocked} 待批</b></span>`);
      if (counts.failed) items.push(`<span class="c-pill-item c-pill-failed"><b>${counts.failed} 失败</b></span>`);
      if (groupSize('submitted')) items.push(`<span class="c-pill-item c-pill-submitted">${groupSize('submitted')} 待验收</span>`);
      const attention = counts.blocked || counts.failed
        ? `<span class="c-attn" data-tone="${counts.blocked ? 'blocked' : 'failed'}" title="${counts.blocked ? `${counts.blocked} 个成员等待审批` : ''}${counts.blocked && counts.failed ? '，' : ''}${counts.failed ? `${counts.failed} 个成员运行失败` : ''}" aria-hidden="true"></span>`
        : '';
      pill.innerHTML = `
        ${stack ? `<span class="c-stack" aria-hidden="true">${stack}</span>` : ''}
        <span class="c-pill-title">团队</span>
        <span class="c-pill-total">${counts.total}</span>
        <span class="c-pill-sep" aria-hidden="true"></span>
        <span class="c-pill-meta">${items.join('') || '<span class="c-pill-item">无进行中</span>'}</span>
        ${attention}
        <span class="c-pill-chev">${icons.chevronUp}</span>`;
      const parts = [`团队，${counts.total} 名成员`];
      if (groupSize('running')) parts.push(`${groupSize('running')} 进行中`);
      if (counts.blocked) parts.push(`${counts.blocked} 等待审批`);
      if (counts.failed) parts.push(`${counts.failed} 运行失败`);
      if (groupSize('submitted')) parts.push(`${groupSize('submitted')} 已提交等待验收`);
      parts.push('展开成员浮层');
      pill.setAttribute('aria-label', parts.join('，'));
      pill.title = '打开团队成员';
    }
    pill.setAttribute('aria-expanded', String(open));
  }

  /* ── Overlay markup ─────────────────────────────────────────── */
  const metaHtml = (parts) => parts.map((part) => {
    if (typeof part === 'string') return `<span>${esc(part)}</span>`;
    return `<span${part.cls ? ` class="${part.cls}"` : ''}>${esc(part.text)}</span>`;
  }).join('<span class="c-dot-sep" aria-hidden="true">·</span>');

  function segmentsHtml() {
    const { counts } = current;
    const { groups } = model();
    const count = (key) => (groups.find((g) => g.key === key) || { members: [] }).members.length;
    const defs = [
      { key: 'all', label: '全部', value: counts.total },
      { key: 'attention', label: '待处理', value: count('attention') },
      { key: 'submitted', label: '待验收', value: count('submitted') },
      { key: 'closed', label: '已结束', value: count('closed') },
    ].filter((d) => d.key === 'all' || d.value > 0);
    if (!defs.some((d) => d.key === mode)) mode = 'all';
    if (defs.length <= 1) return '';
    return `<div class="c-seg" role="group" aria-label="按状态筛选">${defs.map((d) => `
      <button type="button" data-filter="${d.key}" class="${d.key === mode ? 'on' : ''}" aria-pressed="${d.key === mode}">
        ${d.label}<b>${d.value}</b>
      </button>`).join('')}</div>`;
  }

  function buildOverlay() {
    const mobile = isMobile();
    overlay.classList.toggle('is-mobile', mobile);
    pop.setAttribute('aria-modal', String(mobile));

    const { counts, closed } = current;
    const { groups } = model();
    const size = (key) => (groups.find((g) => g.key === key) || { members: [] }).members.length;

    const meta = closed
      ? metaHtml([`${counts.total} 名成员`, '团队已关闭', '只读'])
      : metaHtml([
        `${counts.total} 名成员`,
        size('running') ? `${size('running')} 进行中` : '',
        counts.blocked ? { text: `${counts.blocked} 待批`, cls: 'c-warm' } : '',
        counts.failed ? { text: `${counts.failed} 失败`, cls: 'c-fail' } : '',
        size('submitted') ? `${size('submitted')} 待验收` : '',
      ].filter(Boolean));

    pop.innerHTML = `
      <div class="c-grabber" aria-hidden="true"></div>
      <header class="c-head">
        <button type="button" class="c-cancel" data-c-cancel>取消</button>
        <div class="c-head-main">
          <div class="c-head-line">
            <strong id="c-pop-title">团队</strong>
            <span class="c-head-sub">${esc(F.team.title)}</span>
          </div>
          <div class="c-head-meta" id="c-head-meta">${meta}</div>
        </div>
        <button type="button" class="c-close" data-c-close aria-label="关闭团队浮层">${icons.close}</button>
      </header>
      ${closed ? `<div class="c-closed-note">${icons.lock}<span>团队已关闭，成员会话只读；仍可查看。</span></div>` : ''}
      <div class="c-search-row">
        <label class="c-search">
          ${icons.search}
          <input type="text" data-c-search placeholder="搜索成员或角色" aria-label="搜索成员或角色"
            autocomplete="off" spellcheck="false" value="${esc(query)}">
          <button type="button" class="c-clear" data-c-clear aria-label="清除搜索" ${query ? '' : 'hidden'}>${icons.close}</button>
        </label>
      </div>
      ${segmentsHtml()}
      <div class="c-list" data-c-list></div>
      <div class="c-fade" data-c-fade aria-hidden="true"></div>
      <div class="c-sr" role="status" aria-live="polite" data-c-live></div>`;
    const list = pop.querySelector('[data-c-list]');
    if (list) list.addEventListener('scroll', updateScrollState, { passive: true });
    renderList();
  }

  function groupHtml(group, showEnded) {
    const isEnded = group.key === 'closed';
    const collapsible = isEnded && mode !== 'closed';
    const expanded = !isEnded || showEnded;
    const head = collapsible
      ? `<button type="button" class="c-group-head c-group-toggle" data-c-ended aria-expanded="${expanded}" aria-controls="c-group-closed">
          ${esc(group.label)}<span class="c-group-count">${group.members.length}</span>${icons.chevronDown}
        </button>`
      : `<div class="c-group-head" data-group-head="${group.key}">${esc(group.label)}<span class="c-group-count">${group.members.length}</span></div>`;
    return `
      <section class="c-group" data-group="${group.key}">
        ${head}
        <div class="c-rows" id="c-group-${group.key}" ${expanded ? '' : 'hidden'}>
          ${group.members.map(rowHtml).join('')}
        </div>
      </section>`;
  }

  function rowHtml(m) {
    const st = shell.status(m);
    const bound = shell.isBound(m);
    const dur = bound ? shell.durationLabel(m) : '';
    const reason = m.reason || '没有可绑定的会话';
    const reasoned = st.key === 'failed' || st.key === 'unbound';
    const meta = reasoned
      ? [reason, m.attempts > 1 ? `第 ${m.attempts} 次尝试` : ''].filter(Boolean).join(' · ')
      : [m.role, m.turn ? `第 ${m.turn} 轮` : '', dur].filter(Boolean).join(' · ');
    const label = [m.name, st.label, m.role, shell.levelLabel(m.level)];
    if (st.key === 'unbound') label.push(`不可打开：${reason}`);
    else {
      if (st.key === 'failed') label.push(reason);
      if (m.turn) label.push(`第 ${m.turn} 轮`);
      if (dur) label.push(dur);
    }
    return `
      <button type="button" class="c-row" data-member="${esc(m.key)}" data-state="${st.key}"
        aria-label="${esc(label.filter(Boolean).join('，'))}">
        <span class="c-ava" data-tone="${st.tone}" aria-hidden="true">${esc(initial(m))}</span>
        <span class="c-row-main">
          <span class="c-row-top">
            <span class="c-row-name">${esc(m.name)}</span>
            <span class="c-level">${esc(shell.levelLabel(m.level))}</span>
          </span>
          <span class="c-row-meta" title="${esc(meta)}">${esc(meta)}</span>
        </span>
        <span class="c-row-status" data-tone="${st.tone}"><i aria-hidden="true"></i>${esc(st.label)}</span>
      </button>`;
  }

  const matches = (m, q) => {
    const hay = [m.name, m.role, m.key, shell.status(m).label, shell.levelLabel(m.level)].join(' ').toLowerCase();
    return hay.includes(q);
  };

  function renderList() {
    const list = pop.querySelector('[data-c-list]');
    if (!list) return;
    const live = pop.querySelector('[data-c-live]');
    const q = query.trim().toLowerCase();
    const showEnded = endedOpen || Boolean(q) || mode === 'closed';

    let groups = model().groups;
    if (mode !== 'all') groups = groups.filter((g) => g.key === mode);
    if (q) {
      groups = groups
        .map((g) => ({ ...g, members: g.members.filter((m) => matches(m, q)) }))
        .filter((g) => g.members.length);
    }

    const total = groups.reduce((sum, g) => sum + g.members.length, 0);
    if (!groups.length) {
      list.innerHTML = `
        <div class="c-empty">
          <span>没有匹配${q ? `「${esc(query)}」` : ''}的成员</span>
          <button type="button" data-c-reset>清除筛选</button>
        </div>`;
    } else {
      list.innerHTML = groups.map((g) => groupHtml(g, showEnded)).join('');
    }
    if (live) live.textContent = q ? `找到 ${total} 名成员` : `共 ${total} 名成员`;
    requestAnimationFrame(updateScrollState);
  }

  /* Bottom fade signals that the capped list keeps scrolling. */
  function updateScrollState() {
    const list = pop.querySelector('[data-c-list]');
    if (!list) return;
    const overflow = list.scrollHeight - list.clientHeight > 2;
    const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
    pop.classList.toggle('c-scrollable', overflow);
    pop.classList.toggle('c-at-bottom', !overflow || atBottom);
  }

  /* ── Overlay open / close / position ────────────────────────── */
  function focusables() {
    return Array.from(pop.querySelectorAll('button:not([disabled]), input:not([disabled])'))
      .filter((el) => el.getClientRects().length > 0);
  }

  function positionOverlay() {
    const mobile = isMobile();
    overlay.classList.toggle('is-mobile', mobile);
    pop.setAttribute('aria-modal', String(mobile));
    if (mobile) {
      pop.style.left = '';
      pop.style.bottom = '';
      pop.style.width = '';
      pop.style.maxHeight = '';
      return;
    }
    const rect = pill.getBoundingClientRect();
    const vw = window.innerWidth;
    const width = Math.min(360, vw - 16);
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const bottom = window.innerHeight - rect.top + 7;
    const maxHeight = Math.min(420, Math.max(180, rect.top - 12));
    pop.style.width = `${width}px`;
    pop.style.left = `${left}px`;
    pop.style.bottom = `${bottom}px`;
    pop.style.maxHeight = `${maxHeight}px`;
  }

  const defaultEndedOpen = () => current.members.length <= 20;

  function openOverlay() {
    if (open) return;
    open = true;
    query = '';
    mode = 'all';
    endedOpen = defaultEndedOpen();
    buildOverlay();
    overlay.hidden = false;
    overlay.classList.remove('is-in');
    pill.setAttribute('aria-expanded', 'true');
    positionOverlay();
    requestAnimationFrame(() => {
      overlay.classList.add('is-in');
      updateScrollState();
      const input = pop.querySelector('[data-c-search]');
      (input || pop).focus({ preventScroll: true });
    });
  }

  function closeOverlay(restore) {
    if (!open) return;
    open = false;
    lastClosedAt = performance.now();
    overlay.hidden = true;
    overlay.classList.remove('is-in');
    query = '';
    mode = 'all';
    endedOpen = false;
    pill.setAttribute('aria-expanded', 'false');
    if (restore) pill.focus({ preventScroll: true });
  }

  /* ── Filtering / search ─────────────────────────────────────── */
  function syncSegments() {
    pop.querySelectorAll('[data-filter]').forEach((button) => {
      const on = button.dataset.filter === mode;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    });
  }

  function clearSearch(focusInput) {
    query = '';
    mode = 'all';
    const input = pop.querySelector('[data-c-search]');
    if (input) input.value = '';
    const clear = pop.querySelector('[data-c-clear]');
    if (clear) clear.hidden = true;
    syncSegments();
    renderList();
    if (focusInput && input) input.focus({ preventScroll: true });
  }

  function setFilter(key) {
    mode = key;
    if (key !== 'all') {
      query = '';
      const input = pop.querySelector('[data-c-search]');
      if (input) input.value = '';
      const clear = pop.querySelector('[data-c-clear]');
      if (clear) clear.hidden = true;
    }
    syncSegments();
    renderList();
  }

  function openMemberRow(row) {
    const member = current.members.find((m) => m.key === row.dataset.member);
    if (!member) return;
    if (!shell.isBound(member)) {
      shell.toast(`无法打开「${member.name}」：${member.reason || '没有可绑定的原生会话'}`);
      return;
    }
    closeOverlay(true);
    shell.openMember(member);
  }

  /* ── Events ─────────────────────────────────────────────────── */
  pill.addEventListener('click', () => {
    if (open) closeOverlay(true);
    else openOverlay();
  });

  overlay.addEventListener('pointerdown', (event) => {
    if (event.target.closest('[data-c-scrim]')) closeOverlay(true);
  });

  pop.addEventListener('input', (event) => {
    const input = event.target.closest('[data-c-search]');
    if (!input) return;
    query = input.value.trim();
    if (query && mode !== 'all') {
      mode = 'all';
      syncSegments();
    }
    const clear = pop.querySelector('[data-c-clear]');
    if (clear) clear.hidden = !input.value;
    renderList();
  });

  pop.addEventListener('click', (event) => {
    if (event.target.closest('[data-c-close]') || event.target.closest('[data-c-cancel]')) {
      closeOverlay(true);
      return;
    }
    if (event.target.closest('[data-c-clear]')) {
      clearSearch(true);
      return;
    }
    if (event.target.closest('[data-c-reset]')) {
      clearSearch(true);
      return;
    }
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      setFilter(filter.dataset.filter);
      return;
    }
    const ended = event.target.closest('[data-c-ended]');
    if (ended) {
      const next = ended.getAttribute('aria-expanded') !== 'true';
      ended.setAttribute('aria-expanded', String(next));
      const rows = pop.querySelector('#c-group-closed');
      if (rows) rows.hidden = !next;
      endedOpen = next;
      requestAnimationFrame(updateScrollState);
      return;
    }
    const row = event.target.closest('.c-row');
    if (row) openMemberRow(row);
  });

  pop.addEventListener('keydown', (event) => {
    if (!open) return;
    if (event.key === 'Tab') {
      const items = focusables();
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      if (event.shiftKey && index <= 0) {
        event.preventDefault();
        items[items.length - 1].focus();
      } else if (!event.shiftKey && index === items.length - 1) {
        event.preventDefault();
        items[0].focus();
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const rows = Array.from(pop.querySelectorAll('.c-row'))
        .filter((row) => row.getClientRects().length > 0);
      if (!rows.length) return;
      const index = rows.indexOf(document.activeElement);
      event.preventDefault();
      if (event.key === 'ArrowDown') {
        (index === -1 ? rows[0] : rows[Math.min(index + 1, rows.length - 1)]).focus();
      } else if (index <= 0) {
        const input = pop.querySelector('[data-c-search]');
        if (input) input.focus({ preventScroll: true });
      } else {
        rows[index - 1].focus();
      }
    }
  });

  document.addEventListener('keydown', (event) => {
    if (!open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeOverlay(true);
      return;
    }
    if (event.key === 'Tab' && !pop.contains(document.activeElement)) {
      event.preventDefault();
      const items = focusables();
      if (items.length) items[0].focus();
    }
  }, true);

  document.addEventListener('pointerdown', (event) => {
    if (!open) return;
    if (pop.contains(event.target)) return;
    if (wrap.contains(event.target)) return;
    closeOverlay(true);
  }, true);

  /* The browser moves focus to the clicked surface after pointerdown; put it
     back on the pill so "click outside" ends in the same place as Esc. */
  document.addEventListener('click', (event) => {
    if (open) return;
    if (pop.contains(event.target) || wrap.contains(event.target)) return;
    if (overlay.hidden && document.activeElement !== pill) {
      const recentlyClosed = performance.now() - lastClosedAt < 120;
      if (recentlyClosed) pill.focus({ preventScroll: true });
    }
  }, true);

  window.addEventListener('resize', () => {
    if (open) {
      positionOverlay();
      updateScrollState();
    }
  });
  mq.addEventListener('change', () => {
    if (open) {
      positionOverlay();
      updateScrollState();
    }
  });

  /* The shared shell owns the member sessions, not the lead composer. The
     brief requires the lead composer to be read-only while the team is closed. */
  function syncComposer() {
    const area = slot.parentElement;
    if (!area) return;
    const textarea = area.querySelector('.pt-composer textarea');
    const send = area.querySelector('.pt-composer .pt-send');
    const attach = area.querySelector('.pt-composer .pt-attach');
    if (!textarea) return;
    if (current.closed) {
      if (!textarea.dataset.cPlaceholder) {
        textarea.dataset.cPlaceholder = textarea.getAttribute('placeholder') || '';
      }
      textarea.disabled = true;
      textarea.setAttribute('placeholder', '团队已关闭，只读');
      if (send) send.disabled = true;
      if (attach) attach.disabled = true;
    } else if (textarea.disabled) {
      textarea.disabled = false;
      textarea.setAttribute('placeholder', textarea.dataset.cPlaceholder || '给 weeco 负责人 发消息…');
      if (send) send.disabled = false;
      if (attach) attach.disabled = false;
    }
  }

  function sync() {
    const next = shell.getState();
    const countChanged = next.members.length !== current.members.length;
    current = next;
    renderPill();
    syncComposer();
    if (open) {
      if (countChanged) endedOpen = defaultEndedOpen();
      buildOverlay();
      positionOverlay();
      requestAnimationFrame(() => {
        if (!pop.contains(document.activeElement)) {
          const input = pop.querySelector('[data-c-search]');
          if (input) input.focus({ preventScroll: true });
        }
      });
    }
  }

  shell.onTeamState(sync);
  sync();
})();
