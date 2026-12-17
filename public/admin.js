(function () {
  'use strict';

  const CC = window.CC;
  const esc = CC.esc;
  const icon = CC.icon;

  const state = {
    setupRequired: true,
    authenticated: false,
    authBusy: false,
    authError: '',
    authNotice: null,
    summary: null,
    tab: 'overview',
    subTaskFilter: 'all',
    subSearch: '',
    rosterDraft: null,
    secret: null,
    codesResult: null,
    serverOffset: 0,
    refreshBusy: false,
    working: false,
    logoutBusy: false,
    dialogBusy: false,
    dialogKind: ''
  };
  const els = {};

  function $(id) { return document.getElementById(id); }
  function serverNow() { return Date.now() + state.serverOffset; }
  function initials(name) { return Array.from(String(name || '?').trim())[0] || '?'; }
  function modeOf(s) { return CC.modeInfo(s.settings.identityMode); }
  function safeFileName(text) { return String(text || '下载').replace(/[\\/:*?"<>|]/g, '_').slice(0, 100); }
  function dateStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function renderAuth() {
    els.adminView.hidden = true;
    els.authView.hidden = false;
    els.sessionTools.hidden = true;
    const setup = state.setupRequired;
    const notice = state.authNotice
      ? `<div class="auth-banner ${state.authNotice.kind === 'success' ? 'success' : ''}" role="status">${icon(state.authNotice.kind === 'success' ? 'check' : 'shield')}<span>${esc(state.authNotice.text)}</span></div>`
      : '';
    const error = state.authError
      ? `<div class="auth-banner error" role="alert">${icon('shield')}<span>${esc(state.authError)}</span></div>`
      : '';
    els.authView.innerHTML = `
      <div class="auth-shell">
        <section class="auth-visual" aria-hidden="true">
          <div class="auth-visual-copy">
            <span class="eyebrow-tag">CLASS COLLECT · 管理后台</span>
            <h1>把收作业，<br>变成一件<em>轻松</em>的事。</h1>
            <p>一个属于班级的轻量收集站。发布任务，同学们提交文件，在这里统一查看、导出与备份。</p>
          </div>
          <div class="auth-visual-art">
            <div class="art-sheet sheet-one"><span class="sheet-dot"></span><i></i><i class="short"></i></div>
            <div class="art-sheet sheet-two"><span class="sheet-dot mint"></span><i></i><i class="short"></i><i class="tiny"></i></div>
            <div class="art-check">${icon('check')}</div>
            <div class="art-spark spark-a"></div><div class="art-spark spark-b"></div>
          </div>
          <div class="auth-trust-row">
            <span>${icon('lock')} 口令加盐哈希</span><span>${icon('shield')} 会话保护</span><span>${icon('file')} 本地数据</span>
          </div>
        </section>
        <section class="auth-pane">
          <div class="auth-card">
            <div class="auth-card-mark">${icon(setup ? 'shield' : 'lock')}</div>
            <div class="dialog-kicker">${setup ? '首次使用 · 安全初始化' : '管理员登录'}</div>
            <h2>${setup ? '设置管理员口令' : '欢迎回来'}</h2>
            <p class="auth-lead">${setup ? '为班长后台设置一个专属口令。它不会出现在学生端，也不会有默认口令。' : '输入管理员口令，进入班级工作台。'}</p>
            ${notice}${error}
            <form id="authForm" class="auth-form" novalidate>
              <label class="field" for="authPassword">
                <span class="field-label">${setup ? '新管理员口令' : '管理员口令'}</span>
                <span class="password-wrap"><input class="input" id="authPassword" name="password" type="password" maxlength="128" autocomplete="${setup ? 'new-password' : 'current-password'}" placeholder="${setup ? '至少 8 位，避免常见口令' : '请输入口令'}" required autofocus><button type="button" class="icon-btn password-toggle" data-action="toggle-password" data-target="authPassword" aria-label="显示或隐藏口令">${icon('user')}</button></span>
              </label>
              ${setup ? `<label class="field" for="authConfirm"><span class="field-label">确认口令</span><span class="password-wrap"><input class="input" id="authConfirm" name="confirm" type="password" maxlength="128" autocomplete="new-password" placeholder="再输入一次" required><button type="button" class="icon-btn password-toggle" data-action="toggle-password" data-target="authConfirm" aria-label="显示或隐藏口令">${icon('user')}</button></span></label>
              <p class="field-helper">建议混合使用大小写字母、数字和符号，不要与班级码或其他网站口令相同。</p>` : ''}
              <button class="btn btn-primary btn-block btn-lg auth-submit" type="submit" ${state.authBusy ? 'disabled' : ''}>${state.authBusy ? '<span class="spinner"></span> 请稍候…' : (setup ? '完成初始化并进入后台' : '登录工作台')}${state.authBusy ? '' : icon('arrow')}</button>
            </form>
            <p class="auth-foot">${icon('shield')} <span>连续输错会触发短时限制。管理员口令仅保存在服务器的加盐哈希中。</span></p>
            <a class="auth-back" href="/">${icon('arrow')} 返回学生提交端</a>
          </div>
        </section>
      </div>`;
  }

  function showAuthError(message) {
    state.authError = message || '';
    renderAuth();
    const input = $('authPassword');
    if (input) input.focus();
  }

  async function submitAuth(form) {
    if (state.authBusy) return;
    const setup = state.setupRequired;
    const password = $('authPassword').value;
    const confirm = setup ? $('authConfirm').value : '';
    if (!password) return showAuthError('请输入口令');
    if (setup) {
      if (password.length < 8 || password.length > 128) return showAuthError('口令长度需为 8–128 位');
      if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return showAuthError('为了更安全，口令请同时包含字母和数字');
      if (password !== confirm) return showAuthError('两次输入的口令不一致');
    }
    state.authBusy = true;
    state.authError = '';
    state.authNotice = null;
    renderAuth();
    try {
      const result = await CC.api(setup ? '/api/admin/setup' : '/api/admin/login', { method: 'POST', json: { password } });
      CC.setCsrf(result.csrfToken);
      state.authenticated = true;
      state.authBusy = false;
      state.serverOffset = Date.now();
      await refreshAdmin();
      if (state.authenticated) CC.toast(setup ? '管理员口令已设置，欢迎使用工作台' : '登录成功', 'success');
    } catch (error) {
      state.authBusy = false;
      if (error.code === 'ADMIN_ALREADY_SETUP' || error.code === 'SETUP_REQUIRED') {
        try { const status = await CC.api('/api/admin/status'); state.setupRequired = !status.authenticated && Boolean(status.setupRequired); } catch (ignored) { state.setupRequired = error.code === 'SETUP_REQUIRED'; }
      }
      state.authError = error.code === 'RATE_LIMITED' ? '尝试次数过多，请稍后再试。' : (error.message || '无法完成验证，请稍后重试');
      renderAuth();
    }
  }

  function taskStatus(task) { return task.archived ? 'archived' : (task.expired ? 'closed' : 'open'); }
  function statusPill(task) {
    const key = taskStatus(task);
    const text = key === 'archived' ? '已归档' : key === 'closed' ? '已截止' : '进行中';
    return `<span class="status-pill status-${key}"><span class="status-dot"></span>${text}</span>`;
  }
  function remainingHtml(task) {
    if (task.archived) return '已归档，学生端不可见';
    if (!task.deadline) return '不限截止时间';
    return `<span class="js-remaining" data-deadline="${esc(task.deadline)}">${esc(CC.countdown(task.deadline, serverNow()).text)}</span>`;
  }
  function describeDeadline(task) {
    if (!task.deadline) return '长期有效 · 未设置截止时间';
    return CC.formatDate(task.deadline) + ' 截止';
  }
  function findTask(id) { return (state.summary ? state.summary.tasks : []).find((t) => t.id === id) || null; }
  function findSubmission(id) { return (state.summary ? state.summary.submissions : []).find((s) => s.id === id) || null; }
  function invalidateFilters() {
    const s = state.summary;
    if (!s) return;
    if (state.subTaskFilter !== 'all' && !s.tasks.some((t) => t.id === state.subTaskFilter)) state.subTaskFilter = 'all';
    if (!['overview', 'tasks', 'submissions', 'roster', 'settings'].includes(state.tab)) state.tab = 'overview';
  }

  function renderStats(s) {
    const open = s.tasks.filter((t) => taskStatus(t) === 'open').length;
    const closed = s.tasks.filter((t) => taskStatus(t) === 'closed').length;
    const archived = s.tasks.filter((t) => taskStatus(t) === 'archived').length;
    const bound = s.roster.filter((r) => r.bound).length;
    const withCode = s.roster.filter((r) => r.hasCode).length;
    const mode = modeOf(s);
    const cards = [
      { icon: 'list', tone: 'blue', label: '收集任务', value: s.tasks.length, sub: `${open} 项进行中 · ${closed} 项已截止 · ${archived} 项归档` },
      { icon: 'inbox', tone: 'green', label: '已收提交', value: s.submissions.length, sub: `重交 ${s.submissions.reduce((sum, item) => sum + (item.resubmits || 0), 0)} 次 · 每次提交均保留最新版本` },
      { icon: 'users', tone: 'amber', label: '班级成员', value: s.roster.length, sub: s.settings.identityMode === 'code' ? `${withCode} 人已有专属码，发送后即可登录` : s.settings.identityMode === 'class' ? `${bound} 人已绑定设备，其余同学用班级码加入` : `直接选名模式 · ${s.settings.allowOutside ? '允许名单外访客' : '仅限名单内姓名'}` },
      { icon: 'shield', tone: 'purple', label: '身份验证方式', value: mode.short, sub: mode.title + ' · ' + (mode.key === 'code' ? '一人一码，互不混淆' : mode.key === 'class' ? '一机一人，班级码验证' : '信任优先，自报姓名') }
    ];
    return `<section class="stat-grid" aria-label="数据概览">${cards.map((c) => `
      <article class="stat-card stat-${c.tone}">
        <div class="stat-top"><span class="stat-icon">${icon(c.icon)}</span><span class="stat-label">${esc(c.label)}</span></div>
        <div class="stat-value">${esc(String(c.value))}</div>
        <div class="stat-sub">${esc(c.sub)}</div>
      </article>`).join('')}</section>`;
  }

  function renderOverview(s) {
    const live = s.tasks.filter((t) => taskStatus(t) === 'open')
      .sort((a, b) => (a.deadline ? Date.parse(a.deadline) : Infinity) - (b.deadline ? Date.parse(b.deadline) : Infinity)).slice(0, 4);
    const recent = s.submissions.slice().sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt)).slice(0, 5);
    const mode = modeOf(s);
    const taskRows = live.length ? live.map((t) => {
      const cd = CC.countdown(t.deadline, serverNow());
      return `<button type="button" class="overview-task" data-action="view-task-submissions" data-id="${esc(t.id)}">
        <span class="overview-task-icon${cd.urgent ? ' urgent' : ''}">${icon('file')}</span>
        <span class="overview-task-main"><strong>${esc(t.title)}</strong><small>${t.deadline ? '截止 ' + esc(CC.formatShortDate(t.deadline)) : '未设置截止时间'}</small></span>
        <span class="overview-task-side"><span class="count-badge">${t.submissionCount} 份</span><small class="${cd.urgent ? 'text-danger' : ''}">${esc(t.deadline ? cd.text : '长期有效')}</small></span>
        <span class="chevron">${icon('chevron')}</span>
      </button>`;
    }).join('') : `<div class="mini-empty"><div class="empty-icon soft">${icon('list')}</div><strong>还没有进行中的任务</strong><span>新建一个收集任务，把链接或说明发给同学即可开始。</span><button type="button" class="btn btn-primary btn-sm" data-action="new-task">${icon('plus')} 新建任务</button></div>`;
    const subRows = recent.length ? recent.map((sub) => {
      const task = findTask(sub.taskId);
      return `<button type="button" class="overview-sub" data-action="open-submission" data-task="${esc(sub.taskId)}" data-name="${esc(sub.name)}">
        <span class="avatar avatar-sm avatar-tone-${hashTone(sub.name)}">${esc(initials(sub.name))}</span>
        <span class="overview-sub-main"><strong>${esc(sub.name)}<small>${sub.resubmits ? '重交 ' + sub.resubmits + ' 次' : '已提交'}</small></strong><span>${esc(task ? task.title : '已删除的任务')}</span></span>
        <time>${esc(CC.formatShortDate(sub.updatedAt || sub.createdAt))}</time>
      </button>`;
    }).join('') : `<div class="mini-empty compact"><div class="empty-icon soft">${icon('inbox')}</div><strong>还没有收到提交</strong><span>提交记录会实时汇总在这里。</span></div>`;
    return `
      <div class="overview-layout">
        <div class="overview-main">
          <section class="panel panel-tasks">
            <div class="panel-head"><div><div class="panel-kicker">进行中</div><h2>近期收集任务</h2></div><button type="button" class="link-btn" data-action="set-tab" data-tab="tasks">全部任务 ${icon('arrow')}</button></div>
            <div class="overview-task-list">${taskRows}</div>
          </section>
          <section class="panel">
            <div class="panel-head"><div><div class="panel-kicker">实时动态</div><h2>最近提交</h2></div><button type="button" class="link-btn" data-action="set-tab" data-tab="submissions">全部记录 ${icon('arrow')}</button></div>
            <div class="overview-sub-list">${subRows}</div>
          </section>
        </div>
        <aside class="overview-side">
          <section class="panel identity-panel">
            <div class="identity-panel-head"><span class="identity-panel-icon">${icon('shield')}</span><div><div class="panel-kicker">当前身份方式</div><h2>${esc(mode.title)}</h2></div></div>
            <p>${esc(mode.desc)}</p>
            <div class="identity-facts">
              <div><span>班级</span><strong>${esc(s.settings.className)}</strong></div>
              <div><span>名单人数</span><strong>${s.roster.length} 人</strong></div>
              <div><span>学生入口</span><strong><a href="/" target="_blank" rel="noopener">打开提交端 ${icon('arrow')}</a></strong></div>
            </div>
            <button type="button" class="btn btn-secondary btn-block" data-action="set-tab" data-tab="settings">${icon('settings')} 调整验证方式</button>
            <p class="identity-safe-note">${icon('shield')} 只有管理员可以查看提交记录与附件。</p>
          </section>
          <section class="panel quick-panel">
            <div class="panel-head"><div><div class="panel-kicker">常用操作</div><h2>快捷入口</h2></div></div>
            <div class="quick-links">
              <button type="button" data-action="new-task"><span class="quick-icon blue">${icon('plus')}</span><span><strong>发布收集任务</strong><small>写清要求与截止时间</small></span>${icon('chevron')}</button>
              <button type="button" data-action="set-tab" data-tab="roster"><span class="quick-icon amber">${icon('users')}</span><span><strong>维护班级名单</strong><small>查看成员与绑定状态</small></span>${icon('chevron')}</button>
              <button type="button" data-action="backup"><span class="quick-icon green">${icon('download')}</span><span><strong>下载完整备份</strong><small>包含数据库与全部附件</small></span>${icon('chevron')}</button>
            </div>
          </section>
        </aside>
      </div>`;
  }
  let toneSeed = '';
  function hashTone(text) {
    let hash = 0;
    for (let i = 0; i < String(text).length; i++) hash = (hash * 31 + String(text).charCodeAt(i)) >>> 0;
    return hash % 4;
  }

  function renderTasks(s) {
    const rows = s.tasks.map((task) => {
      const status = taskStatus(task);
      const collected = task.submissionCount;
      const rosterHint = s.roster.length && (s.settings.identityMode === 'class' || s.settings.identityMode === 'code') ? `<small>/ ${s.roster.length} 位成员</small>` : '';
      return `<tr>
        <td data-label="任务"><div class="task-title-cell"><span class="task-row-icon status-${status}">${icon(task.archived ? 'archive' : 'file')}</span><div><strong>${esc(task.title)}</strong><small>${task.desc ? esc(task.desc.slice(0, 72)) + (task.desc.length > 72 ? '…' : '') : '暂无说明'}</small></div></div></td>
        <td data-label="状态">${statusPill(task)}</td>
        <td data-label="截止时间"><div class="deadline-cell"><span>${task.deadline ? esc(CC.formatDate(task.deadline)) : '不限时间'}</span><small class="${status === 'open' && task.deadline && CC.countdown(task.deadline, serverNow()).urgent ? 'text-danger' : ''}">${status === 'archived' ? '学生端不可见' : (task.deadline ? (task.expired ? '已截止 · 只读保留' : remainingHtml(task)) : '长期有效')}</small></div></td>
        <td data-label="已提交"><div class="count-cell"><strong>${collected}</strong> 份${rosterHint}</div></td>
        <td data-label="操作"><div class="row-actions">
          <button type="button" class="icon-btn" data-action="view-task-submissions" data-id="${esc(task.id)}" title="查看提交" aria-label="查看「${esc(task.title)}」的提交">${icon('inbox')}</button>
          <button type="button" class="icon-btn" data-action="edit-task" data-id="${esc(task.id)}" title="编辑任务" aria-label="编辑「${esc(task.title)}」">${icon('settings')}</button>
          <button type="button" class="icon-btn" data-action="export-zip" data-task="${esc(task.id)}" title="打包下载附件" aria-label="打包下载「${esc(task.title)}」的附件" ${collected ? '' : 'disabled'}>${icon('download')}</button>
          <button type="button" class="icon-btn" data-action="toggle-archive" data-id="${esc(task.id)}" title="${task.archived ? '取消归档' : '归档任务'}" aria-label="${task.archived ? '取消归档' : '归档'}「${esc(task.title)}」">${icon(task.archived ? 'refresh' : 'archive')}</button>
          <button type="button" class="icon-btn danger" data-action="delete-task" data-id="${esc(task.id)}" title="删除任务" aria-label="删除「${esc(task.title)}」">${icon('trash')}</button>
        </div></td>
      </tr>`;
    }).join('');
    return `<section class="panel tab-panel">
      <div class="panel-head"><div><div class="panel-kicker">任务管理</div><h2>收集任务 <span class="count-pill">${s.tasks.length}</span></h2><p>归档会隐藏学生端入口但保留数据；删除将同时移除提交与附件。</p></div><button type="button" class="btn btn-primary" data-action="new-task">${icon('plus')} 新建任务</button></div>
      ${s.tasks.length ? `<div class="table-wrap"><table class="data-table task-table"><thead><tr><th>任务</th><th>状态</th><th>截止时间</th><th>已收</th><th class="align-right">操作</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-state"><div class="empty-icon">${icon('inbox')}</div><h3>从第一个收集任务开始</h3><p>给任务起个清晰的名字，按需设置截止时间、备注栏与是否允许重交。</p><button type="button" class="btn btn-primary" data-action="new-task">${icon('plus')} 新建收集任务</button></div>`}
    </section>`;
  }

  function filteredSubmissions(s) {
    const q = state.subSearch.trim().toLowerCase();
    return s.submissions.filter((sub) => {
      if (state.subTaskFilter !== 'all' && sub.taskId !== state.subTaskFilter) return false;
      if (!q) return true;
      const task = findTask(sub.taskId);
      const haystack = [sub.name, sub.note, sub.noteValue, task ? task.title : '', ...sub.files.map((f) => f.name)].join('\n').toLowerCase();
      return haystack.includes(q);
    }).sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
  }

  function renderNoteCell(sub) {
    const text = sub.note || sub.noteValue || '';
    if (!text) return '<span class="muted">—</span>';
    return (sub.noteLabel ? `<span class="note-label-chip">${esc(sub.noteLabel)}</span>` : '') + `<div class="note-cell-text">${esc(text)}</div>`;
  }

  function renderFileCell(sub) {
    if (!sub.files.length) return '<span class="muted">仅备注，无附件</span>';
    return `<div class="sub-files">${sub.files.map((file) => `
      <div class="sub-file">
        ${file.inline ? `<button type="button" class="admin-thumb" data-action="preview-file" data-url="${esc(file.url)}" data-name="${esc(file.name)}" aria-label="预览 ${esc(file.name)}"><img src="${esc(file.url)}?inline=1" alt="" loading="lazy"></button>` : `<span class="file-ext">${esc(CC.extLabel(file.name))}</span>`}
        <span class="sub-file-main"><button type="button" class="file-name-btn" data-action="download-file" data-url="${esc(file.url)}" data-name="${esc(file.name)}" title="下载 ${esc(file.name)}">${esc(file.name)}</button><small>${esc(CC.formatBytes(file.size))}</small></span>
        <button type="button" class="icon-btn tiny" data-action="download-file" data-url="${esc(file.url)}" data-name="${esc(file.name)}" aria-label="下载 ${esc(file.name)}" title="下载">${icon('download')}</button>
      </div>`).join('')}</div>`;
  }

  function renderSubmissionRowsHtml(s) {
    const items = filteredSubmissions(s);
    if (!items.length) {
      const filtering = state.subTaskFilter !== 'all' || state.subSearch.trim();
      return `<tr><td colspan="6" class="table-empty"><div class="mini-empty compact"><div class="empty-icon soft">${icon(filtering ? 'list' : 'inbox')}</div><strong>${filtering ? '没有符合条件的提交' : '还没有收到任何提交'}</strong><span>${filtering ? '试试清除搜索词，或切换到其他任务。' : '同学提交后会出现在这里，可查看附件、备注并导出。'}</span>${filtering ? '<button type="button" class="btn btn-secondary btn-sm" data-action="clear-sub-filters">清除筛选</button>' : ''}</div></td></tr>`;
    }
    return items.map((sub) => {
      const task = findTask(sub.taskId);
      const time = sub.updatedAt || sub.createdAt;
      const mode = sub.identityMode === 'legacy' ? '旧版数据' : CC.modeInfo(sub.identityMode).short;
      return `<tr>
        <td data-label="提交人"><div class="person-cell"><span class="avatar avatar-sm avatar-tone-${hashTone(sub.name)}">${esc(initials(sub.name))}</span><div><strong>${esc(sub.name)}</strong><small>${esc(mode)}${sub.resubmits ? ' · 重交 ' + sub.resubmits + ' 次' : ''}</small></div></div></td>
        <td data-label="任务"><div class="sub-task-cell"><strong>${esc(task ? task.title : '未知任务')}</strong>${task && task.archived ? '<small>任务已归档</small>' : ''}</div></td>
        <td data-label="提交时间"><div class="deadline-cell"><span>${esc(CC.formatDate(time))}</span><small>首次 ${esc(CC.formatShortDate(sub.createdAt))}</small></div></td>
        <td data-label="附件">${renderFileCell(sub)}</td>
        <td data-label="备注"><div class="note-cell">${renderNoteCell(sub)}</div></td>
        <td data-label="操作"><button type="button" class="icon-btn danger" data-action="delete-submission" data-id="${esc(sub.id)}" title="删除提交" aria-label="删除 ${esc(sub.name)} 的提交">${icon('trash')}</button></td>
      </tr>`;
    }).join('');
  }

  function taskProgress(s, task) {
    const subs = s.submissions.filter((sub) => sub.taskId === task.id);
    const submittedKeys = new Set();
    const rosterKeys = new Set(s.roster.map((member) => member.name.toLowerCase()));
    const outside = [];
    const seenOutside = new Set();
    for (const sub of subs) {
      const key = String(sub.name || '').toLowerCase();
      submittedKeys.add(key);
      if (!rosterKeys.has(key) && !seenOutside.has(key)) { seenOutside.add(key); outside.push(sub.name); }
    }
    const members = s.roster.map((member) => ({ name: member.name, done: submittedKeys.has(member.name.toLowerCase()) }));
    const missing = members.filter((m) => !m.done).map((m) => m.name);
    return { members, outside, done: members.length - missing.length, missing, total: members.length };
  }

  function renderProgressPanel(s, task) {
    const p = taskProgress(s, task);
    if (!p.total && !p.outside.length) {
      return `<section class="progress-panel" aria-label="提交进度"><div class="progress-head"><div><h3>谁交了，谁还没交</h3><p>还没有导入班级名单。先到「名单」页导入全班姓名，这里就会自动对照出谁交了、谁还没交。</p></div></div></section>`;
    }
    const chips = p.members.map((m) => `<span class="student-chip ${m.done ? 'is-done' : 'is-missing'}" title="${esc(m.name)} · ${m.done ? '已提交' : '未提交'}">${m.done ? `<span class="chip-check">${icon('check')}</span>` : ''}<span class="chip-name">${esc(m.name)}</span></span>`).join('');
    const outsideChips = p.outside.map((name) => `<span class="student-chip is-done is-outside" title="${esc(name)} · 名单外提交"><span class="chip-check">${icon('check')}</span><span class="chip-name">${esc(name)}</span><span class="chip-tag">名单外</span></span>`).join('');
    const allDone = p.total > 0 && p.missing.length === 0;
    return `<section class="progress-panel" aria-label="谁交了谁没交">
      <div class="progress-head">
        <div>
          <h3>谁交了，谁还没交</h3>
          <div class="progress-legend">
            <span class="legend-item legend-done"><i></i>已交 ${p.done} 人</span>
            <span class="legend-item legend-missing"><i></i>未交 ${p.missing.length} 人</span>
            <span class="legend-item legend-total">名单共 ${p.total} 人</span>
            ${p.outside.length ? `<span class="legend-item legend-outside">名单外已交 ${p.outside.length} 人</span>` : ''}
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-action="copy-missing" data-task="${esc(task.id)}">${icon('copy')} 复制未交名单</button>
      </div>
      <div class="student-chips">${chips}${outsideChips}</div>
      ${allDone ? `<p class="progress-all-done">${icon('check')} 名单上的同学都已经提交了。</p>` : ''}
    </section>`;
  }

  function renderSubmissions(s) {
    const selected = state.subTaskFilter !== 'all' ? findTask(state.subTaskFilter) : null;
    const options = ['<option value="all">全部任务</option>', ...s.tasks.map((t) => `<option value="${esc(t.id)}" ${state.subTaskFilter === t.id ? 'selected' : ''}>${esc(t.title)}</option>`)].join('');
    const count = filteredSubmissions(s).length;
    return `<section class="panel tab-panel">
      <div class="panel-head"><div><div class="panel-kicker">提交总览</div><h2>提交记录 <span class="count-pill" id="submissionCount">${count}</span></h2><p>查看谁交了、谁还没交；选择具体任务后，可以复制未交名单、导出提交统计或整包下载附件。</p></div></div>
      <div class="toolbar">
        <label class="select-wrap"><span class="sr-only">按任务筛选</span><select class="input select" id="subTaskFilter">${options}</select></label>
        <label class="search-wrap"><span class="search-icon">${icon('list')}</span><span class="sr-only">搜索提交</span><input class="input" id="subSearch" type="search" maxlength="80" placeholder="搜索姓名、备注或文件名…" value="${esc(state.subSearch)}" autocomplete="off"></label>
        <div class="toolbar-actions">
          ${selected ? `<button type="button" class="btn btn-secondary btn-sm" data-action="copy-missing" data-task="${esc(selected.id)}">${icon('copy')} 复制未交名单</button><button type="button" class="btn btn-secondary btn-sm" data-action="export-csv" data-task="${esc(selected.id)}" data-only="0">${icon('download')} 提交统计 CSV</button><button type="button" class="btn btn-secondary btn-sm" data-action="export-csv" data-task="${esc(selected.id)}" data-only="1">${icon('list')} 未交名单 CSV</button><button type="button" class="btn btn-primary btn-sm" data-action="export-zip" data-task="${esc(selected.id)}" ${selected.submissionCount ? '' : 'disabled'}>${icon('download')} 打包下载附件</button>` : `<span class="toolbar-hint">${icon('file')} 在上方选择一个具体任务，即可查看谁没交、复制未交名单或导出 CSV / ZIP</span>`}
        </div>
      </div>
      ${selected ? renderProgressPanel(s, selected) : ''}
      <div class="table-wrap"><table class="data-table sub-table"><thead><tr><th>提交人</th><th>任务</th><th>提交时间</th><th>附件</th><th>备注</th><th class="align-right">操作</th></tr></thead><tbody id="submissionRows">${renderSubmissionRowsHtml(s)}</tbody></table></div>
    </section>`;
  }

  function renderRoster(s) {
    const text = state.rosterDraft !== null ? state.rosterDraft : s.roster.map((r) => r.name).join('\n');
    const bound = s.roster.filter((r) => r.bound).length;
    const rows = s.roster.map((member, index) => {
      let badge;
      if (s.settings.identityMode === 'class') badge = member.bound ? '<span class="soft-badge good">已绑定设备</span>' : '<span class="soft-badge neutral">未绑定</span>';
      else if (s.settings.identityMode === 'code') badge = member.hasCode ? '<span class="soft-badge good">专属码已生成</span>' : '<span class="soft-badge warn">待生成专属码</span>';
      else badge = '<span class="soft-badge neutral">直接选名</span>';
      return `<tr><td><div class="person-cell"><span class="avatar avatar-sm avatar-tone-${index % 4}">${esc(initials(member.name))}</span><strong>${esc(member.name)}</strong></div></td><td>${badge}</td><td class="align-right">${s.settings.identityMode === 'class' && member.bound ? `<button type="button" class="btn btn-ghost btn-sm" data-action="reset-binding" data-id="${esc(member.id)}" data-name="${esc(member.name)}">解除绑定</button>` : '<span class="muted">—</span>'}</td></tr>`;
    }).join('');
    return `<div class="roster-layout">
      <section class="panel">
        <div class="panel-head"><div><div class="panel-kicker">名单维护</div><h2>导入班级名单 <span class="count-pill">${s.roster.length} 人</span></h2><p>每行填写一位同学的姓名，也支持用逗号、顿号、空格或 Tab 分隔；行首序号会自动去除，最多 1000 人。</p></div></div>
        <form id="rosterForm">
          <label class="field" for="rosterText"><span class="field-label">成员姓名</span><textarea class="textarea roster-textarea" id="rosterText" maxlength="30000" rows="14" placeholder="例如：&#10;张三&#10;李四&#10;王五" spellcheck="false">${esc(text)}</textarea></label>
          <div class="form-actions"><span class="field-helper">${icon('shield')} 已保存的名单用于身份核对与未交统计；重名会被拒绝。</span><button class="btn btn-primary" type="submit">${icon('check')} 保存名单</button></div>
        </form>
        <div class="inline-note">修改名单后，被移除的成员会同时失去已生成的身份绑定与专属码；其余同学的提交数据不受影响。</div>
      </section>
      <section class="panel">
        <div class="panel-head"><div><div class="panel-kicker">成员状态</div><h2>已登记成员 <span class="count-pill">${s.roster.length}</span></h2><p>${s.settings.identityMode === 'class' ? `已有 ${bound} 人绑定设备。重置绑定后，该同学需要重新使用班级码加入。` : s.settings.identityMode === 'code' ? `已有 ${s.roster.filter((r) => r.hasCode).length} 人生成专属码。明文只在生成时显示一次。` : '当前为直接选名模式，不强制绑定设备。'}</p></div>${s.settings.identityMode === 'class' && bound ? `<button type="button" class="btn btn-ghost btn-sm danger-text" data-action="reset-all-bindings">${icon('refresh')} 重置全部绑定</button>` : ''}</div>
        ${s.roster.length ? `<div class="table-wrap"><table class="data-table roster-table"><thead><tr><th>姓名</th><th>身份状态</th><th class="align-right">操作</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-state compact"><div class="empty-icon soft">${icon('users')}</div><h3>名单还是空的</h3><p>在左侧输入同学姓名并保存，就可以给同学生成专属码或班级码加入。</p></div>`}
      </section>
    </div>`;
  }

  function renderSettings(s) {
    const st = s.settings;
    const mode = st.identityMode;
    const modeButton = (key) => {
      const m = CC.modeInfo(key);
      return `<label class="mode-option ${mode === key ? 'is-selected' : ''}" data-mode-option="${key}">
        <input type="radio" name="settingsMode" value="${key}" ${mode === key ? 'checked' : ''}>
        <span class="mode-option-top"><span class="mode-radio" aria-hidden="true"></span></span>
        <strong>${esc(m.title)}</strong><small>${esc(m.desc)}</small>
      </label>`;
    };
    const withCodes = s.roster.filter((r) => r.hasCode).length;
    const bound = s.roster.filter((r) => r.bound).length;
    let modeExtra = '';
    if (mode === 'class') {
      modeExtra = `<div class="mode-extra">
        <div class="mode-extra-head"><div><strong>班级码</strong><p>学生凭班级码验证身份，同一台设备只能绑定一位同学。</p></div><button type="button" class="btn btn-secondary btn-sm" data-action="rotate-join-code">${icon('refresh')} ${st.hasJoinCode ? '重新生成班级码' : '生成班级码'}</button></div>
        ${state.secret ? `<div class="secret-panel"><div><span>新班级码 · 仅本次可见</span><code>${esc(state.secret.code)}</code></div><button type="button" class="btn btn-primary btn-sm" data-action="copy-code" data-code="${esc(state.secret.code)}">${icon('copy')} 复制</button></div><p class="secret-hint">关闭页面后不会再次显示明文；如忘记，请重新生成（旧班级码将失效）。</p>` : `<p class="inline-note">${st.hasJoinCode ? '班级码已经设置。出于安全考虑，服务器只保存哈希，不保存明文；如忘记或泄露，请重新生成。' : '尚未生成班级码。点击右上角按钮生成后，发给班级成员即可加入。'}</p>`}
        <p class="inline-note">当前已有 ${bound} / ${s.roster.length} 位同学完成设备绑定。重新生成班级码会使旧码和所有学生会话立即失效，但不会删除提交。</p>
      </div>`;
    } else if (mode === 'code') {
      modeExtra = `<div class="mode-extra">
        <div class="mode-extra-head"><div><strong>每人专属码</strong><p>每位同学的专属码互相独立，适合需要严格区分提交人的场景。</p></div><div class="button-row"><button type="button" class="btn btn-secondary btn-sm" data-action="generate-missing" ${s.roster.length ? '' : 'disabled'}>${icon('plus')} 生成缺失的码</button>${withCodes ? `<button type="button" class="btn btn-ghost btn-sm danger-text" data-action="reset-all-codes">${icon('refresh')} 重置全部</button>` : ''}</div></div>
        <div class="mode-progress"><div class="mode-progress-text"><span>已有专属码</span><strong>${withCodes} / ${s.roster.length} 人</strong></div><div class="progress-track"><i style="width:${s.roster.length ? Math.round(withCodes / s.roster.length * 100) : 0}%"></i></div></div>
        ${state.codesResult ? `<div class="inline-note with-action"><span>最近生成了 ${state.codesResult.codes.length} 个专属码，明文仅暂存在当前页面内存中。</span><button type="button" class="link-btn" data-action="show-codes-result">再次查看本次结果 ${icon('arrow')}</button></div>` : ''}
        <p class="inline-note">专属码明文只在生成时显示一次，请及时复制或下载 CSV 并分别发给同学。遗失后可单独重置全部（现有专属码将失效）。</p>
      </div>`;
    } else {
      modeExtra = `<div class="mode-extra">
        <div class="mode-extra-head"><div><strong>直接选名</strong><p>学生在提交端直接点选或填写自己的姓名。无需邀请码或密码，适合自愿提交、彼此信任的班级。</p></div></div>
        <label class="check-row allow-outside-row" data-allow-outside ${mode === 'open' ? '' : 'hidden'}><input type="checkbox" id="allowOutside" ${st.allowOutside ? 'checked' : ''}><span><strong>允许名单外的同学提交</strong><small>开启后，学生可以手动输入不在班级名单里的姓名，以独立访客身份提交。关闭则只能从名单中选择。</small></span></label>
        <div class="inline-alert warning">${icon('shield')} <span>直接选名模式无法验证姓名归属，也无法阻止他人冒用姓名。请只在不需要严格区分提交人的场景使用；如需可信身份，请改用「每人专属码」或「班级码 + 设备绑定」。</span></div>
      </div>`;
    }
    const codeSummary = s.roster.length ? (withCodes === s.roster.length ? '全部成员均已生成' : `${s.roster.length - withCodes} 人尚未生成`) : '名单为空';
    return `<div class="settings-grid">
      <section class="panel settings-identity">
        <div class="panel-head"><div><div class="panel-kicker">班级与身份</div><h2>工作区设置</h2><p>选择适合你班级的身份验证方式，随时可以切换，已有提交数据会完整保留。</p></div></div>
        <form id="settingsForm">
<label class="field" for="settingsClassName"><span class="field-label">班级名称</span><input class="input" id="settingsClassName" maxlength="40" value="${esc(st.className)}" placeholder="例如：高二（3）班" required></label>
          <fieldset class="mode-fieldset"><legend class="field-label">身份验证方式 <span class="field-helper">三选一</span></legend><div class="mode-options" role="radiogroup" aria-label="身份验证方式">${modeButton('code')}${modeButton('class')}${modeButton('open')}</div></fieldset>
          <div class="inline-alert info">${icon('shield')} <span>切换保存后，所有学生需要按新的验证方式重新登录，已提交的内容不受影响。${mode === 'code' ? ' 当前：' + codeSummary + '。' : ''}</span></div>
          <div class="form-actions"><span class="field-helper">学生端入口：<a href="/" target="_blank" rel="noopener">打开提交页 ${icon('arrow')}</a></span><button type="submit" class="btn btn-primary">保存身份设置</button></div>
        </form>
        ${modeExtra}
      </section>
      <div class="settings-side">
        <section class="panel">
          <div class="panel-head"><div><div class="panel-kicker">访问安全</div><h2>管理员口令</h2></div></div>
          <p class="panel-text">后台口令使用 scrypt 加盐哈希保存，不再有默认口令。上次更新：${st.adminPasswordUpdatedAt ? esc(CC.formatDate(st.adminPasswordUpdatedAt)) : '初始化时设置'}。</p>
          <div class="inline-alert safe">${icon('lock')} <span>建议定期更换，并与其他网站口令区分。修改后其他已登录的管理员会话会全部失效。</span></div>
          <button type="button" class="btn btn-secondary btn-block" data-action="change-password">${icon('lock')} 修改管理员口令</button>
        </section>
        <section class="panel">
          <div class="panel-head"><div><div class="panel-kicker">数据安全</div><h2>备份与恢复</h2></div></div>
          <p class="panel-text">完整备份是一个 ZIP 包，包含当前数据库、任务、名单、提交记录与全部附件文件。备份未加密，请妥善保管。</p>
          <div class="backup-actions"><button type="button" class="btn btn-secondary btn-block" data-action="backup">${icon('download')} 下载完整备份</button><button type="button" class="btn btn-ghost btn-block danger-text" data-action="pick-restore">${icon('upload')} 从备份恢复</button></div>
          <div class="inline-alert warning compact">${icon('shield')} <span>恢复会先校验备份包，校验通过后整体覆盖当前数据，并让所有管理员与学生重新登录。操作前建议先下载一份当前备份。</span></div>
          <input type="file" id="restorePicker" accept=".zip,application/zip" hidden>
        </section>
        <section class="panel about-panel"><div class="about-mark">${icon('book')}</div><div><strong>Class Collect</strong><span>零依赖 · 本地数据 · 模块化班级收集工具</span></div></section>
      </div>
    </div>`;
  }

  function renderAdmin() {
    const s = state.summary;
    els.authView.hidden = true;
    els.adminView.hidden = false;
    els.sessionTools.hidden = false;
    if (!s) return;
    const mode = modeOf(s);
    const tabs = [
      { key: 'overview', label: '概览', icon: 'book' },
      { key: 'tasks', label: '任务', icon: 'list', count: s.tasks.length },
      { key: 'submissions', label: '提交', icon: 'inbox', count: s.submissions.length },
      { key: 'roster', label: '名单', icon: 'users', count: s.roster.length },
      { key: 'settings', label: '设置', icon: 'settings' }
    ];
    let content;
    if (state.tab === 'tasks') content = renderTasks(s);
    else if (state.tab === 'submissions') content = renderSubmissions(s);
    else if (state.tab === 'roster') content = renderRoster(s);
    else if (state.tab === 'settings') content = renderSettings(s);
    else content = renderOverview(s);
    els.adminView.innerHTML = `
      <section class="admin-hero">
        <div class="admin-hero-copy"><div class="hero-eyebrow"><span class="pulse-dot"></span> 管理后台 · ${esc(CC.formatDate(new Date()))}</div><h1>${esc(s.settings.className)}<span>工作台</span></h1><p>查看收集进度、管理班级成员，并把每一份提交妥善归档。当前使用「${esc(mode.title)}」验证身份。</p></div>
        <div class="admin-hero-art" aria-hidden="true"><div class="hero-sheet hero-sheet-one"><i></i><i></i></div><div class="hero-sheet hero-sheet-two"><i></i><i class="short"></i><span></span></div><div class="hero-badge">${icon('check')}</div><span class="hero-dot hd-one"></span><span class="hero-dot hd-two"></span></div>
      </section>
      ${renderStats(s)}
      <nav class="admin-tabs" aria-label="后台导航">${tabs.map((t) => `<button type="button" class="admin-tab ${state.tab === t.key ? 'is-active' : ''}" data-action="set-tab" data-tab="${t.key}" ${state.tab === t.key ? 'aria-current="page"' : ''}>${icon(t.icon)}<span>${t.label}</span>${typeof t.count === 'number' ? `<em>${t.count}</em>` : ''}</button>`).join('')}</nav>
      <div id="tabContent" class="tab-content">${content}</div>`;
    if (els.adminRefresh) els.adminRefresh.classList.toggle('is-loading', state.refreshBusy);
  }

  function renderSubmissionRows() {
    const s = state.summary;
    const tbody = $('submissionRows');
    if (!s || !tbody) return;
    tbody.innerHTML = renderSubmissionRowsHtml(s);
    const count = $('submissionCount');
    if (count) count.textContent = String(filteredSubmissions(s).length);
  }

  function tickClocks() {
    if (!state.authenticated) return;
    let needRefresh = false;
    document.querySelectorAll('.js-remaining[data-deadline]').forEach((el) => {
      const info = CC.countdown(el.dataset.deadline, serverNow());
      el.textContent = info.text;
      if (info.expired) needRefresh = true;
    });
    if (needRefresh && !state.refreshBusy && !state.working) refreshAdmin({ silent: true });
  }

  function openDialog(html, kind, options) {
    const opts = options || {};
    const dialog = els.adminDialog;
    if (!dialog) return;
    if (dialog.open) dialog.close();
    dialog.className = 'dialog admin-dialog' + (opts.wide ? ' wide' : '');
    dialog.dataset.dismissible = opts.dismissible === false ? 'false' : 'true';
    dialog.innerHTML = html;
    state.dialogKind = kind || '';
    state.dialogBusy = false;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    const focusTarget = dialog.querySelector('[data-autofocus]') || dialog.querySelector('input, button, textarea');
    if (focusTarget) focusTarget.focus();
  }

  function closeAdminDialog(force) {
    const dialog = els.adminDialog;
    if (!dialog) return;
    if (state.dialogBusy && !force) return;
    state.dialogBusy = false;
    state.dialogKind = '';
    dialog.dataset.dismissible = '';
    if (dialog.open) dialog.close();
    dialog.innerHTML = '';
  }

  function setDialogBusy(busy) {
    state.dialogBusy = Boolean(busy);
    const dialog = els.adminDialog;
    if (!dialog) return;
    dialog.querySelectorAll('input, textarea, select, button').forEach((el) => { el.disabled = Boolean(busy); });
  }

  function showDialogError(message) {
    const box = $('dialogError');
    if (!box) { CC.toast(message, 'error'); return; }
    box.textContent = message || '操作失败，请重试';
    box.hidden = false;
    box.scrollIntoView({ block: 'nearest' });
  }

  function toLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function openTaskEditor(taskId) {
    const task = taskId ? findTask(taskId) : null;
    if (taskId && !task) { CC.toast('这个任务已经不存在', 'error'); return; }
    const isEdit = Boolean(task);
    const data = task || { title: '', desc: '', deadline: '', allowResubmit: true, noteLabel: '' };
    openDialog(`
      <div class="dialog-head"><div><div class="dialog-kicker">${isEdit ? '编辑任务' : '发布收集'}</div><h2>${isEdit ? '修改任务设置' : '新建收集任务'}</h2><p class="dialog-lead">${isEdit ? '保存后立即生效，已提交的记录不会被改动。' : '写清楚要收什么、什么时候截止，再把提交入口告诉同学。'}</p></div><button type="button" class="icon-btn dialog-x" data-action="dialog-cancel" aria-label="关闭">×</button></div>
      <form id="taskForm" class="dialog-form" novalidate>
        <label class="field" for="taskTitle"><span class="field-label">任务名称 <em>*</em></span><input class="input" id="taskTitle" maxlength="80" value="${esc(data.title)}" placeholder="例如：期中学习心得 / 第三次实验报告" required data-autofocus></label>
        <label class="field" for="taskDesc"><span class="field-label">任务说明</span><textarea class="textarea" id="taskDesc" maxlength="500" rows="3" placeholder="提交格式、命名要求或其他注意事项（可选）">${esc(data.desc || '')}</textarea></label>
        <div class="form-grid">
          <label class="field" for="taskDeadline"><span class="field-label">截止时间 <small>可选</small></span><input class="input" id="taskDeadline" type="datetime-local" value="${toLocalInput(data.deadline)}"><span class="field-helper">留空表示长期有效；到期后服务器会自动拒绝提交与撤回。</span></label>
          <label class="field" for="taskNoteLabel"><span class="field-label">备注栏名称 <small>可选</small></span><input class="input" id="taskNoteLabel" maxlength="20" value="${esc(data.noteLabel || '')}" placeholder="例如：学号、心得、说明"><span class="field-helper">留空则使用默认的「备注」。</span></label>
        </div>
        <label class="check-row"><input type="checkbox" id="taskAllowResubmit" ${data.allowResubmit !== false ? 'checked' : ''}><span><strong>允许在截止前重新提交和撤回</strong><small>关闭后，每位同学只能提交一次，提交后不能再次替换或撤回；适合需要严格锁定首次提交的任务。</small></span></label>
        <div class="dialog-error" id="dialogError" role="alert" hidden></div>
        <div class="dialog-actions"><button type="button" class="btn btn-ghost" data-action="dialog-cancel">取消</button><button type="submit" class="btn btn-primary">${icon('check')} ${isEdit ? '保存修改' : '发布任务'}</button></div>
      </form>`, 'task', { wide: true, dismissible: false });
    state.dialogContext = isEdit ? task.id : '';
  }

  async function submitTaskForm() {
    if (state.dialogBusy) return;
    const title = $('taskTitle').value.trim();
    const desc = $('taskDesc').value.trim();
    const label = $('taskNoteLabel').value.trim();
    const rawDeadline = $('taskDeadline').value;
    let deadline = '';
    if (!title) { showDialogError('请填写任务名称'); $('taskTitle').focus(); return; }
    if (title.length > 80) { showDialogError('任务名称不能超过 80 个字符'); $('taskTitle').focus(); return; }
    if (rawDeadline) {
      const d = new Date(rawDeadline);
      if (isNaN(d.getTime())) { showDialogError('截止时间格式无效，请重新选择'); $('taskDeadline').focus(); return; }
      deadline = d.toISOString();
    }
    const payload = { title, desc, deadline, allowResubmit: $('taskAllowResubmit').checked, noteLabel: label };
    if (state.dialogContext) payload.id = state.dialogContext;
    setDialogBusy(true);
    const err = $('dialogError'); if (err) err.hidden = true;
    try {
      await CC.api('/api/admin/task', { method: 'POST', json: { task: payload } });
      const wasEdit = Boolean(payload.id);
      closeAdminDialog(true);
      await refreshAdmin({ silent: true });
      CC.toast(wasEdit ? '任务设置已保存' : '任务已发布，学生端现在可以看到', 'success');
    } catch (error) {
      setDialogBusy(false);
      if (error.code === 'ADMIN_AUTH') { expireSession(); return; }
      showDialogError(error.message || '保存失败，请稍后重试');
    }
  }

  function openPasswordDialog() {
    openDialog(`
      <div class="dialog-head"><div><div class="dialog-kicker">访问安全</div><h2>修改管理员口令</h2><p class="dialog-lead">修改成功后，其他设备上的管理员会话会全部退出，本设备保持登录。</p></div><button type="button" class="icon-btn dialog-x" data-action="dialog-cancel" aria-label="关闭">×</button></div>
      <form id="passwordForm" class="dialog-form" novalidate>
        <label class="field" for="passwordCurrent"><span class="field-label">当前口令</span><span class="password-wrap"><input class="input" id="passwordCurrent" type="password" maxlength="128" autocomplete="current-password" required data-autofocus><button type="button" class="icon-btn password-toggle" data-action="toggle-password" data-target="passwordCurrent" aria-label="显示或隐藏口令">${icon('user')}</button></span></label>
        <label class="field" for="passwordNew"><span class="field-label">新口令</span><span class="password-wrap"><input class="input" id="passwordNew" type="password" maxlength="128" autocomplete="new-password" placeholder="8–128 位，建议混合字母、数字与符号" required><button type="button" class="icon-btn password-toggle" data-action="toggle-password" data-target="passwordNew" aria-label="显示或隐藏口令">${icon('user')}</button></span></label>
        <label class="field" for="passwordConfirm"><span class="field-label">确认新口令</span><input class="input" id="passwordConfirm" type="password" maxlength="128" autocomplete="new-password" required></label>
        <div class="dialog-error" id="dialogError" role="alert" hidden></div>
        <div class="dialog-actions"><button type="button" class="btn btn-ghost" data-action="dialog-cancel">取消</button><button type="submit" class="btn btn-primary">${icon('lock')} 更新口令</button></div>
      </form>`, 'password', { dismissible: false });
    state.dialogContext = '';
  }

  async function submitPasswordForm() {
    if (state.dialogBusy) return;
    const current = $('passwordCurrent').value;
    const next = $('passwordNew').value;
    const confirmValue = $('passwordConfirm').value;
    if (!current) { showDialogError('请输入当前口令'); $('passwordCurrent').focus(); return; }
    if (next.length < 8 || next.length > 128) { showDialogError('新口令长度需为 8–128 位'); $('passwordNew').focus(); return; }
    if (!/[A-Za-z]/.test(next) || !/[0-9]/.test(next)) { showDialogError('为了更安全，新口令请同时包含字母和数字'); $('passwordNew').focus(); return; }
    if (next !== confirmValue) { showDialogError('两次输入的新口令不一致'); $('passwordConfirm').focus(); return; }
    if (next === current) { showDialogError('新口令不能与当前口令相同'); $('passwordNew').focus(); return; }
    setDialogBusy(true);
    const err = $('dialogError'); if (err) err.hidden = true;
    try {
      const result = await CC.api('/api/admin/password', { method: 'POST', json: { currentPassword: current, newPassword: next } });
      CC.setCsrf(result.csrfToken);
      closeAdminDialog(true);
      await refreshAdmin({ silent: true });
      CC.toast('管理员口令已更新，其他管理员会话已退出', 'success');
    } catch (error) {
      setDialogBusy(false);
      if (error.code === 'ADMIN_AUTH') { expireSession(); return; }
      if (error.code === 'BAD_CURRENT_PASSWORD') showDialogError('当前口令不正确');
      else if (error.code === 'PASSWORD_CHANGED') { closeAdminDialog(true); expireSession('口令刚刚已在其他地方修改，请重新登录'); }
      else showDialogError(error.message || '修改失败，请稍后重试');
    }
  }

  function openImagePreview(url, name) {
    const src = url + (url.includes('?') ? '&' : '?') + 'inline=1';
    openDialog(`<div class="dialog-head"><div><div class="dialog-kicker">图片预览</div><h2>${esc(name)}</h2></div><button type="button" class="icon-btn dialog-x" data-action="dialog-cancel" aria-label="关闭">×</button></div><div class="image-preview-wrap"><img class="image-preview" id="previewImage" src="${esc(src)}" alt="${esc(name)}"></div><div class="dialog-actions"><button type="button" class="btn btn-secondary" data-action="download-file" data-url="${esc(url)}" data-name="${esc(name)}">${icon('download')} 下载图片</button><button type="button" class="btn btn-primary" data-action="dialog-cancel">关闭</button></div>`, 'image', { wide: true, dismissible: true });
    const img = $('previewImage');
    if (img) img.addEventListener('error', () => { img.insertAdjacentHTML('afterend', '<div class="inline-alert warning">图片无法加载，可能文件已损坏或不存在。</div>'); img.remove(); });
  }

  function openSecretDialog() {
    if (!state.secret) return;
    openDialog(`
      <div class="dialog-head"><div><div class="dialog-kicker">仅本次显示</div><h2>班级码已生成</h2><p class="dialog-lead">把班级码发给班里同学。同学在提交端输入班级码，验证后选择自己的姓名即可绑定本机。</p></div><button type="button" class="icon-btn dialog-x" data-action="dialog-cancel" aria-label="关闭">×</button></div>
      <div class="secret-dialog-body"><div class="code-display"><code>${esc(state.secret.code)}</code><button type="button" class="btn btn-secondary btn-sm" data-action="copy-code" data-code="${esc(state.secret.code)}">${icon('copy')} 复制班级码</button></div><div class="inline-alert warning">${icon('shield')} <span>出于安全考虑，服务器只保存班级码的哈希，关闭后不会再次显示明文。如忘记或怀疑泄露，请重新生成（旧码立即失效）。</span></div></div>
      <div class="dialog-actions"><button type="button" class="btn btn-primary" data-action="dialog-cancel">我已保存</button></div>`, 'secret', { dismissible: false });
  }

  function openCodesDialog() {
    if (!state.codesResult || !state.codesResult.codes.length) return;
    const result = state.codesResult;
    const title = result.revoked ? '专属码已全部重置' : '专属码已生成';
    openDialog(`
      <div class="dialog-head"><div><div class="dialog-kicker">仅本次显示 · ${result.codes.length} 个专属码</div><h2>${title}</h2><p class="dialog-lead">每位同学对应一个独立专属码，请分别发给本人。生成后服务器只保存哈希，关闭窗口后明文不会再次显示。</p></div><button type="button" class="icon-btn dialog-x" data-action="dialog-cancel" aria-label="关闭">×</button></div>
      <div class="inline-alert warning">${icon('shield')} <span>请现在复制或下载 CSV 保存。若稍后遗失，只能重新生成；重新生成后旧码立即失效。</span></div>
      <div class="codes-list">${result.codes.map((item, index) => `<div class="code-row"><span class="code-index">${index + 1}</span><span class="code-name">${esc(item.name)}</span><code>${esc(item.code)}</code><button type="button" class="icon-btn" data-action="dialog-copy-code" data-index="${index}" title="复制 ${esc(item.name)} 的专属码" aria-label="复制 ${esc(item.name)} 的专属码">${icon('copy')}</button></div>`).join('')}</div>
      <div class="dialog-actions spread"><button type="button" class="btn btn-secondary btn-sm" data-action="dialog-copy-all-codes">${icon('copy')} 复制全部</button><button type="button" class="btn btn-secondary btn-sm" data-action="dialog-download-codes">${icon('download')} 下载 CSV</button><button type="button" class="btn btn-primary" data-action="dialog-cancel">我已保存，关闭</button></div>`, 'codes', { wide: true, dismissible: false });
  }

  function csvCell(value) {
    let text = String(value == null ? '' : value);
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function triggerBlobDownload(filename, content, mime) {
    const blob = new Blob(['\uFEFF' + content], { type: mime || 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = safeFileName(filename); a.rel = 'noopener';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function downloadCodesCsv() {
    if (!state.codesResult || !state.codesResult.codes.length) return;
    let csv = '姓名,专属码\r\n';
    state.codesResult.codes.forEach((item) => { csv += csvCell(item.name) + ',' + csvCell(item.code) + '\r\n'; });
    triggerBlobDownload('专属码_' + dateStamp() + '.csv', csv);
    CC.toast('已下载专属码 CSV，请妥善保管', 'success');
  }

  async function copyValue(text) {
    if (!text) return;
    try { await CC.copyText(text); CC.toast('已复制到剪贴板', 'success'); }
    catch (error) { CC.toast('复制失败，请手动选择文本复制', 'error'); }
  }

  function handleError(error) {
    if (!error) return;
    if (error.code === 'ADMIN_AUTH') { expireSession('登录已过期，请重新输入管理员口令'); return; }
    CC.toast(error.message || '操作失败，请稍后重试', 'error');
  }

  async function guarded(task) {
    if (state.working) return;
    state.working = true;
    try { return await task(); }
    catch (error) { handleError(error); }
    finally { state.working = false; }
  }

  function resetWorkspaceState() {
    state.summary = null;
    state.tab = 'overview';
    state.subTaskFilter = 'all';
    state.subSearch = '';
    state.rosterDraft = null;
    state.secret = null;
    state.codesResult = null;
    state.working = false;
    state.refreshBusy = false;
    state.logoutBusy = false;
    if (els.adminRefresh) els.adminRefresh.classList.remove('is-loading');
  }

  function expireSession(message) {
    closeAdminDialog(true);
    resetWorkspaceState();
    state.authenticated = false;
    CC.setCsrf('');
    state.setupRequired = false;
    state.authBusy = false;
    state.authNotice = null;
    state.authError = message || '会话已失效，请重新登录';
    renderAuth();
  }

  function renderOffline(message) {
    els.adminView.innerHTML = `<section class="panel offline-panel"><div class="empty-state"><div class="empty-icon">${icon('refresh')}</div><h3>暂时无法连接到服务器</h3><p>${esc(message || '请检查服务是否仍在运行，然后重试。')}</p><button type="button" class="btn btn-primary" data-action="refresh">${icon('refresh')} 重新加载</button></div></section>`;
  }

  async function refreshAdmin(options) {
    const opts = options || {};
    if (state.refreshBusy) return;
    state.refreshBusy = true;
    if (els.adminRefresh) els.adminRefresh.classList.add('is-loading');
    try {
      const data = await CC.api('/api/admin/summary');
      state.serverOffset = data.serverNow - Date.now();
      state.summary = data;
      invalidateFilters();
      if (state.authenticated) renderAdmin();
    } catch (error) {
      if (error.code === 'ADMIN_AUTH' || error.status === 401) { expireSession('登录已过期，请重新输入管理员口令'); return; }
      if (!state.summary && state.authenticated) renderOffline(error.message);
      else if (!opts.silent) CC.toast(error.message || '刷新失败，请稍后重试', 'error');
    } finally {
      state.refreshBusy = false;
      if (els.adminRefresh) els.adminRefresh.classList.remove('is-loading');
    }
  }

  async function logoutAdmin() {
    if (state.logoutBusy || state.working) return;
    state.logoutBusy = true;
    if (els.adminLogout) els.adminLogout.disabled = true;
    try {
      await CC.api('/api/admin/logout', { method: 'POST', json: {} });
      closeAdminDialog(true);
      resetWorkspaceState();
      state.authenticated = false;
      CC.setCsrf('');
      state.setupRequired = false;
      state.authError = '';
      state.authNotice = null;
      renderAuth();
      CC.toast('已退出管理后台', 'success');
    } catch (error) {
      if (error.code === 'ADMIN_AUTH') { expireSession(); return; }
      CC.toast(error.message || '退出失败，请稍后重试', 'error');
    } finally {
      state.logoutBusy = false;
      if (els.adminLogout) els.adminLogout.disabled = false;
    }
  }

  async function saveRoster() {
    if (state.working) return;
    const field = $('rosterText');
    if (!field) return;
    state.rosterDraft = field.value;
    await guarded(async () => {
      const result = await CC.api('/api/admin/roster', { method: 'POST', json: { text: state.rosterDraft } });
      state.rosterDraft = null;
      await refreshAdmin({ silent: true });
      CC.toast(`名单已保存，共 ${result.count} 位成员`, 'success');
    });
  }

  async function syncSettingsMode(mode) {
    document.querySelectorAll('[data-mode-option]').forEach((el) => { el.classList.toggle('is-selected', el.dataset.modeOption === mode); });
    const row = document.querySelector('[data-allow-outside]');
    if (row) row.hidden = mode !== 'open';
  }

  async function saveSettings() {
    if (state.working) return;
    const className = $('settingsClassName').value.trim();
    const selected = document.querySelector('input[name="settingsMode"]:checked');
    const allowInput = $('allowOutside');
    if (!className) { CC.toast('请填写班级名称', 'error'); $('settingsClassName').focus(); return; }
    if (className.length > 40) { CC.toast('班级名称不能超过 40 个字符', 'error'); $('settingsClassName').focus(); return; }
    if (!selected) { CC.toast('请选择一种身份验证方式', 'error'); return; }
    const mode = selected.value;
    const before = state.summary.settings.identityMode;
    const allowOutside = allowInput ? allowInput.checked : state.summary.settings.allowOutside;
    const changed = mode !== before;
    await guarded(async () => {
      if (changed) {
        const next = CC.modeInfo(mode);
        const detail = mode === 'class'
          ? '系统会生成新的班级码，请复制后发给同学；每台设备只能绑定一位同学。'
          : mode === 'code'
            ? '名单中的同学需要各自的专属码才能登录；尚未生成的同学可以在保存后补生成。'
            : '学生将直接选择或填写姓名，姓名归属不再经过强验证，请确认适合你的班级。';
        const ok = await CC.confirm({ title: `切换为「${next.title}」？`, message: `保存后，所有学生当前的身份会话会立即失效，需要按新方式重新验证。已提交的任务和文件都会保留。${detail}`, confirmText: '切换并保存', danger: mode === 'open' });
        if (!ok) return;
      }
      const result = await CC.api('/api/admin/settings', { method: 'POST', json: { className, identityMode: mode, allowOutside } });
      state.secret = result.joinCode ? { code: result.joinCode } : null;
      if (mode !== 'code') state.codesResult = null;
      await refreshAdmin({ silent: true });
      if (result.joinCode) openSecretDialog();
      CC.toast(changed ? '身份验证方式已切换，学生需按新方式重新进入' : '班级设置已保存', 'success');
    });
  }

  async function deleteTaskById(id) {
    const task = findTask(id);
    if (!task) return;
    await guarded(async () => {
      const ok = await CC.confirm({
        title: `删除任务「${task.title}」？`,
        message: task.submissionCount ? `该任务已有 ${task.submissionCount} 条提交，删除后连同全部附件与备注一起永久移除，无法恢复。建议先取消并下载备份。` : '删除后学生端不再显示这个任务，操作无法撤销。',
        confirmText: '永久删除', danger: true
      });
      if (!ok) return;
      const result = await CC.api('/api/admin/task-delete', { method: 'POST', json: { id } });
      if (state.subTaskFilter === id) state.subTaskFilter = 'all';
      await refreshAdmin({ silent: true });
      CC.toast(result.removedSubmissions ? `任务已删除，同时移除 ${result.removedSubmissions} 条提交` : '任务已删除', 'success');
    });
  }

  async function toggleArchive(id) {
    const task = findTask(id);
    if (!task) return;
    await guarded(async () => {
      if (!task.archived) {
        const ok = await CC.confirm({ title: `归档「${task.title}」？`, message: '归档后学生端不再显示该任务，也无法再提交、重交或撤回。已有提交和文件仍完整保留，可继续查看、导出，也可以随时取消归档。', confirmText: '归档任务' });
        if (!ok) return;
      }
      await CC.api('/api/admin/task', { method: 'POST', json: { task: { id: task.id, archived: !task.archived } } });
      await refreshAdmin({ silent: true });
      CC.toast(task.archived ? '已取消归档，任务重新出现在学生端' : '任务已归档，学生端不再显示', 'success');
    });
  }

  async function deleteSubmissionById(id) {
    const sub = findSubmission(id);
    if (!sub) return;
    const task = findTask(sub.taskId);
    await guarded(async () => {
      const ok = await CC.confirm({ title: `删除 ${sub.name} 的这条提交？`, message: `将同时永久删除「${task ? task.title : '未知任务'}」的这份提交、${sub.files.length} 个附件与备注。学生端会恢复为未交状态；如果任务仍在截止前且允许重交，对方可以再次提交。`, confirmText: '删除提交', danger: true });
      if (!ok) return;
      await CC.api('/api/admin/submission-delete', { method: 'POST', json: { id } });
      await refreshAdmin({ silent: true });
      CC.toast('提交已删除', 'success');
    });
  }

  async function copyMissingNames(taskId) {
    if (!state.summary) return;
    const task = findTask(taskId);
    if (!task) { CC.toast('任务不存在或已被删除', 'error'); return; }
    if (!state.summary.roster.length) { CC.toast('还没有导入班级名单', 'info'); return; }
    const p = taskProgress(state.summary, task);
    const text = p.missing.length
      ? `【${task.title}】未交名单（${p.missing.length} 人）：${p.missing.join('、')}`
      : `【${task.title}】名单上的 ${p.total} 位同学都已提交。`;
    try {
      await CC.copyText(text);
      CC.toast(p.missing.length ? `已复制未交名单（${p.missing.length} 人）` : '已复制：名单上的同学都已提交', 'success');
    } catch (error) {
      CC.toast('复制失败，请手动选择文本复制', 'error');
    }
  }

  async function exportCsv(taskId, onlyMissing) {
    const task = findTask(taskId);
    if (!task) { CC.toast('任务不存在或已被删除', 'error'); return; }
    await guarded(async () => {
      const path = '/api/admin/export/csv?taskId=' + encodeURIComponent(task.id) + '&onlyMissing=' + (onlyMissing ? '1' : '0');
      const filename = task.title + (onlyMissing ? '_未交名单.csv' : '_提交统计.csv');
      await CC.downloadFile(path, safeFileName(filename));
      CC.toast(onlyMissing ? '未交名单 CSV 已开始下载' : '提交统计 CSV 已开始下载', 'success');
    });
  }

  async function exportZip(taskId) {
    const task = findTask(taskId);
    if (!task) { CC.toast('任务不存在或已被删除', 'error'); return; }
    if (!task.submissionCount) { CC.toast('这项任务还没有可打包的提交', 'info'); return; }
    await guarded(async () => {
      CC.toast('正在整理附件并生成压缩包，请稍候…', 'info');
      const result = await CC.downloadFile('/api/admin/export/zip?taskId=' + encodeURIComponent(task.id), safeFileName(task.title + '_全部文件.zip'));
      CC.toast('附件压缩包已开始下载（' + CC.formatBytes(result.size) + '）', 'success');
    });
  }

  async function downloadAttachment(url, name) {
    await guarded(async () => { await CC.downloadFile(url, name || '下载'); });
  }

  async function backupCurrent() {
    if (!state.summary) return;
    await guarded(async () => {
      const className = state.summary.settings.className;
      CC.toast('正在准备完整备份，包含全部附件，请稍候…', 'info');
      const result = await CC.downloadFile('/api/admin/backup', safeFileName(className + '_备份.zip'));
      CC.toast('备份已开始下载（' + CC.formatBytes(result.size) + '），请妥善保管', 'success');
    });
  }

  async function restoreFromFile(file) {
    if (!file || !state.summary) return;
    await guarded(async () => {
      const ok = await CC.confirm({ title: '从备份恢复全部数据？', message: `即将用「${file.name}」（${CC.formatBytes(file.size)}）覆盖当前全部数据：任务、名单、提交记录、附件、班级设置与管理员口令。当前数据不会自动保留，建议先取消并下载一份当前备份。恢复成功后，所有人都需要重新登录。`, confirmText: '校验并恢复', danger: true });
      if (!ok) return;
      CC.toast('正在校验并恢复备份，请稍候，不要关闭页面…', 'info');
      const result = await CC.api('/api/admin/restore', { method: 'POST', raw: file, headers: { 'Content-Type': 'application/zip' } });
      const restored = result.restored || {};
      closeAdminDialog(true);
      resetWorkspaceState();
      state.authenticated = false;
      CC.setCsrf('');
      state.setupRequired = false;
      state.authBusy = false;
      state.authError = '';
      state.authNotice = { kind: 'success', text: `备份已恢复（${restored.students || 0} 位成员、${restored.tasks || 0} 个任务、${restored.submissions || 0} 条提交、${restored.files || 0} 个附件）。请使用备份中的管理员口令重新登录。` };
      renderAuth();
    });
  }

  async function rotateJoinCode() {
    if (!state.summary) return;
    const hadCode = state.summary.settings.hasJoinCode;
    await guarded(async () => {
      if (hadCode) {
        const ok = await CC.confirm({ title: '重新生成班级码？', message: '旧班级码将立即失效，所有学生需要重新输入新班级码验证；如需让另一台设备加入，管理员可能需要先解除原设备绑定。已有提交数据不受影响。', confirmText: '生成新班级码', danger: true });
        if (!ok) return;
      }
      const result = await CC.api('/api/admin/join-code/rotate', { method: 'POST', json: {} });
      state.secret = { code: result.joinCode };
      await refreshAdmin({ silent: true });
      openSecretDialog();
      CC.toast('新班级码已生成，请复制并保存', 'success');
    });
  }

  async function generateCodes(action) {
    if (!state.summary) return;
    const s = state.summary;
    if (action === 'resetAll' && !s.roster.length) { CC.toast('名单为空，请先添加成员', 'info'); return; }
    if (action === 'generateMissing' && s.roster.length && s.roster.every((r) => r.hasCode)) { CC.toast('所有成员都已经有专属码了', 'info'); return; }
    await guarded(async () => {
      if (action === 'resetAll') {
        const withCode = s.roster.filter((r) => r.hasCode).length;
        const ok = await CC.confirm({ title: '重置全部同学的专属码？', message: `将重新为名单中的 ${s.roster.length} 位同学生成专属码。${withCode ? `此前 ${withCode} 个专属码会立即失效，` : ''}在专属码模式下，所有学生需要用新码重新登录。已经提交的作业和备注不会删除。`, confirmText: '重置全部专属码', danger: true });
        if (!ok) return;
      }
      const result = await CC.api('/api/admin/student-codes', { method: 'POST', json: { action } });
      if (!result.codes || !result.codes.length) { CC.toast('没有需要生成的专属码', 'info'); return; }
      state.codesResult = { codes: result.codes, revoked: Boolean(result.revoked) };
      await refreshAdmin({ silent: true });
      openCodesDialog();
      CC.toast(`已生成 ${result.codes.length} 个专属码，请及时保存`, 'success');
    });
  }

  async function resetBinding(studentId, name) {
    await guarded(async () => {
      const ok = await CC.confirm({ title: `解除 ${name} 的设备绑定？`, message: '解除后，该同学当前会话会失效，需要使用班级码重新验证并绑定设备。已有提交不受影响。', confirmText: '解除绑定' });
      if (!ok) return;
      const result = await CC.api('/api/admin/bindings/reset', { method: 'POST', json: { studentId } });
      await refreshAdmin({ silent: true });
      CC.toast(result.removed ? `已解除 ${name} 的设备绑定` : `${name} 当前没有设备绑定`, result.removed ? 'success' : 'info');
    });
  }

  async function resetAllBindings() {
    if (!state.summary) return;
    const bound = state.summary.roster.filter((r) => r.bound).length;
    if (!bound) { CC.toast('当前没有已绑定的设备', 'info'); return; }
    await guarded(async () => {
      const ok = await CC.confirm({ title: '重置全部设备绑定？', message: `将解除全部 ${bound} 位同学的设备绑定，并使其身份会话失效。之后每台设备都需要重新使用班级码加入。任务与提交数据不受影响。`, confirmText: '重置全部绑定', danger: true });
      if (!ok) return;
      const result = await CC.api('/api/admin/bindings/reset', { method: 'POST', json: {} });
      await refreshAdmin({ silent: true });
      CC.toast(`已重置全部绑定，共解除 ${result.removed || 0} 台设备`, 'success');
    });
  }

  function togglePassword(btn) {
    const input = $(btn.dataset.target);
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
    btn.setAttribute('aria-pressed', input.type === 'text' ? 'true' : 'false');
  }

  async function onAdminClick(event) {
    const btn = event.target.closest('[data-action]');
    if (!btn || btn.disabled || !els.adminView.contains(btn)) return;
    const action = btn.dataset.action;
    if (action === 'refresh') { refreshAdmin({ silent: false }); return; }
    if (action === 'set-tab') { state.tab = btn.dataset.tab; renderAdmin(); return; }
    if (action === 'new-task') { openTaskEditor(null); return; }
    if (action === 'edit-task') { openTaskEditor(btn.dataset.id); return; }
    if (action === 'view-task-submissions') { state.subTaskFilter = btn.dataset.id; state.subSearch = ''; state.tab = 'submissions'; renderAdmin(); return; }
    if (action === 'open-submission') { state.subTaskFilter = btn.dataset.task; state.subSearch = btn.dataset.name || ''; state.tab = 'submissions'; renderAdmin(); return; }
    if (action === 'clear-sub-filters') { state.subTaskFilter = 'all'; state.subSearch = ''; renderAdmin(); return; }
    if (action === 'toggle-password') { togglePassword(btn); return; }
    if (action === 'copy-code') { await copyValue(btn.dataset.code); return; }
    if (action === 'download-file') { await downloadAttachment(btn.dataset.url, btn.dataset.name); return; }
    if (action === 'preview-file') { openImagePreview(btn.dataset.url, btn.dataset.name); return; }
    if (action === 'delete-task') { await deleteTaskById(btn.dataset.id); return; }
    if (action === 'toggle-archive') { await toggleArchive(btn.dataset.id); return; }
    if (action === 'delete-submission') { await deleteSubmissionById(btn.dataset.id); return; }
    if (action === 'export-zip') { await exportZip(btn.dataset.task); return; }
    if (action === 'copy-missing') { await copyMissingNames(btn.dataset.task); return; }
    if (action === 'export-csv') { await exportCsv(btn.dataset.task, btn.dataset.only === '1'); return; }
    if (action === 'generate-missing' || action === 'generate-missing-inline') { await generateCodes('generateMissing'); return; }
    if (action === 'reset-all-codes') { await generateCodes('resetAll'); return; }
    if (action === 'show-codes-result') { openCodesDialog(); return; }
    if (action === 'rotate-join-code') { await rotateJoinCode(); return; }
    if (action === 'reset-binding') { await resetBinding(btn.dataset.id, btn.dataset.name); return; }
    if (action === 'reset-all-bindings') { await resetAllBindings(); return; }
    if (action === 'backup') { await backupCurrent(); return; }
    if (action === 'pick-restore') { if (state.working) return; const picker = $('restorePicker'); if (picker) picker.click(); return; }
    if (action === 'change-password') { if (state.working) return; openPasswordDialog(); return; }
  }

  async function onAdminSubmit(event) {
    const id = event.target.id;
    if (!id) return;
    event.preventDefault();
    if (id === 'rosterForm') await saveRoster();
    else if (id === 'settingsForm') await saveSettings();
  }

  function onAdminInput(event) {
    const target = event.target;
    if (target.id === 'subSearch') {
      state.subSearch = target.value;
      clearTimeout(onAdminInput.timer);
      onAdminInput.timer = setTimeout(renderSubmissionRows, 120);
    } else if (target.id === 'rosterText') {
      state.rosterDraft = target.value;
    }
  }

  async function onAdminChange(event) {
    const target = event.target;
    if (target.id === 'subTaskFilter') {
      if (state.working) return;
      state.subTaskFilter = target.value;
      state.subSearch = '';
      renderAdmin();
    } else if (target.id === 'restorePicker') {
      const file = target.files && target.files[0];
      target.value = '';
      if (file) await restoreFromFile(file);
    } else if (target.name === 'settingsMode') {
      if (state.working) return;
      await syncSettingsMode(target.value);
    }
  }

  async function onDialogClick(event) {
    const btn = event.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === 'dialog-cancel') { if (!state.dialogBusy) closeAdminDialog(); return; }
    if (action === 'toggle-password') { togglePassword(btn); return; }
    if (action === 'copy-code') { await copyValue(btn.dataset.code); return; }
    if (action === 'download-file') { await downloadAttachment(btn.dataset.url, btn.dataset.name); return; }
    if (action === 'dialog-copy-code') {
      const item = state.codesResult && state.codesResult.codes[Number(btn.dataset.index)];
      if (item) await copyValue(item.code);
      return;
    }
    if (action === 'dialog-copy-all-codes') {
      if (state.codesResult) await copyValue(state.codesResult.codes.map((item) => item.name + '\t' + item.code).join('\n'));
      return;
    }
    if (action === 'dialog-download-codes') { downloadCodesCsv(); return; }
  }

  async function onDialogSubmit(event) {
    const id = event.target.id;
    if (!id) return;
    event.preventDefault();
    if (id === 'taskForm') await submitTaskForm();
    else if (id === 'passwordForm') await submitPasswordForm();
  }

  function bindEvents() {
    if (els.adminRefresh) els.adminRefresh.addEventListener('click', () => { refreshAdmin({ silent: false }); });
    if (els.adminLogout) els.adminLogout.addEventListener('click', logoutAdmin);
    if (els.authView) {
      els.authView.addEventListener('submit', (event) => { event.preventDefault(); if (event.target.id === 'authForm') submitAuth(event.target); });
      els.authView.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-action="toggle-password"]');
        if (btn) togglePassword(btn);
      });
    }
    if (els.adminView) {
      els.adminView.addEventListener('click', onAdminClick);
      els.adminView.addEventListener('submit', onAdminSubmit);
      els.adminView.addEventListener('input', onAdminInput);
      els.adminView.addEventListener('change', onAdminChange);
    }
    if (els.adminDialog) {
      els.adminDialog.addEventListener('click', (event) => {
        if (event.target === els.adminDialog) { if (els.adminDialog.dataset.dismissible === 'true' && !state.dialogBusy) closeAdminDialog(); return; }
        onDialogClick(event);
      });
      els.adminDialog.addEventListener('submit', onDialogSubmit);
      els.adminDialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        if (state.dialogBusy) return;
        if (els.adminDialog.dataset.dismissible === 'true') closeAdminDialog();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.authenticated && state.summary && !state.working && !state.dialogBusy && !state.refreshBusy) refreshAdmin({ silent: true });
    });
  }

  async function init() {
    els.authView = $('authView');
    els.adminView = $('adminView');
    els.adminRefresh = $('adminRefresh');
    els.adminLogout = $('adminLogout');
    els.adminDialog = $('adminDialog');
    els.sessionTools = document.querySelector('.session-tools');
    if (!els.authView || !els.adminView) return;
    bindEvents();
    try {
      const status = await CC.api('/api/admin/status');
      state.setupRequired = Boolean(status.setupRequired);
      state.serverOffset = status.serverNow - Date.now();
      if (status.authenticated) {
        state.authenticated = true;
        CC.setCsrf(status.csrfToken);
        await refreshAdmin({ silent: true });
      } else {
        renderAuth();
      }
    } catch (error) {
      state.authError = error.code === 'NETWORK_ERROR' ? '无法连接到服务器，请确认服务已启动后刷新页面重试。' : (error.message || '加载失败，请刷新页面重试');
      renderAuth();
    }
    setInterval(tickClocks, 1000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
