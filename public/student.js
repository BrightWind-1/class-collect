(function () {
  'use strict';
  var CC = window.CC;
  var esc = CC.esc, api = CC.api, icon = CC.icon, modeInfo = CC.modeInfo;
  var state = {
    pub: null, context: { authenticated: false }, mine: [], openTaskId: null, editingTaskId: null,
    drafts: {}, controllers: {}, serverOffset: 0, loading: true, submittingTaskId: null, expiredMap: {}, lastLoaded: 0,
    auth: { busy: false, error: '', classCode: '', students: null, roster: null, allowOutside: false, loadingRoster: false }
  };
  var els = {};
  var tickTimer = null;

  function $(id) { return document.getElementById(id); }
  function initial(name) {
    var chars = Array.from(String(name || '').trim());
    return chars.length ? chars[0].toUpperCase() : '?';
  }
  function now() { return Date.now() + state.serverOffset; }
  function findTask(id) {
    var list = state.pub ? state.pub.tasks : [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function findMine(taskId) {
    for (var i = 0; i < state.mine.length; i++) if (state.mine[i].taskId === taskId) return state.mine[i];
    return null;
  }
  function isExpired(task) { return Boolean(task.deadline && Date.parse(task.deadline) <= now()); }
  function modeHint(mode, allowOutside) {
    if (mode === 'code') return '输入班长单独发给你的 12 位专属码，即可查看自己的提交。';
    if (mode === 'class') return '输入班级码，再选择自己的姓名，完成本机绑定。';
    return allowOutside ? '直接选择名单里的姓名开始提交，也可以输入其他姓名（身份仅为自报，不保证真实）。' : '直接选择班级名单里的姓名即可开始，无需额外验证。';
  }

  async function load(options) {
    var opts = options || {};
    if (!opts.silent) {
      state.loading = true;
      if (els.refreshBtn) els.refreshBtn.classList.add('is-spinning');
    }
    try {
      var first = await Promise.all([api('/api/public'), api('/api/student/context')]);
      var pub = first[0], context = first[1];
      var mine = [];
      if (context.authenticated) {
        try { mine = (await api('/api/my')).mine || []; }
        catch (error) {
          if (error.code === 'IDENTITY_REQUIRED' || error.status === 401) {
            context = await api('/api/student/context');
            mine = [];
          } else throw error;
        }
      }
      state.pub = pub;
      state.context = context;
      state.mine = mine;
      state.serverOffset = (pub.serverNow || Date.now()) - Date.now();
      state.lastLoaded = Date.now();
      if (state.openTaskId && !findTask(state.openTaskId)) state.openTaskId = null;
      if (state.editingTaskId) {
        var editing = findTask(state.editingTaskId);
        if (!context.authenticated || !editing || isExpired(editing)) cleanupDraft(state.editingTaskId, true);
      }
      if (state.openTaskId && context.authenticated && !state.editingTaskId) {
        var openedFresh = findTask(state.openTaskId);
        if (openedFresh && !isExpired(openedFresh) && !findMine(state.openTaskId)) {
          state.editingTaskId = state.openTaskId;
          if (!state.drafts[state.openTaskId]) state.drafts[state.openTaskId] = { note: '', files: [], error: '' };
        }
      }
      state.expiredMap = {};
      pub.tasks.forEach(function (task) { state.expiredMap[task.id] = isExpired(task); });
      render();
      if (opts.toast) CC.toast(opts.toast, opts.kind || 'success');
    } catch (error) {
      if (!state.pub) renderFatal(error.message);
      else CC.toast(error.message || '刷新失败，请稍后重试', 'error');
    } finally {
      state.loading = false;
      if (els.refreshBtn) els.refreshBtn.classList.remove('is-spinning');
    }
  }

  function renderFatal(message) {
    if (els.workspace) els.workspace.innerHTML = '<div class="empty-state"><div class="empty-icon">' + icon('inbox') + '</div><h3>暂时无法打开班级收集箱</h3><p>' + esc(message) + '</p><button type="button" class="btn btn-primary" data-action="reload-page">重新加载</button></div>';
    if (els.workspace) els.workspace.hidden = false;
  }

  function render() {
    if (!state.pub) return;
    var pub = state.pub, mode = pub.identityMode, info = modeInfo(mode);
    document.title = pub.className + ' · 班级收集箱';
    els.brandClass.textContent = pub.className;
    els.brandSub.textContent = '班级收集箱';
    renderChip();
    renderHero(info);
    renderWorkspace();
  }

  function renderChip() {
    if (!state.context.authenticated) {
      els.identityChip.hidden = true;
      els.identityChip.innerHTML = '';
      return;
    }
    els.identityChip.hidden = false;
    els.identityChip.innerHTML = '<span class="avatar avatar-sm">' + esc(initial(state.context.name)) + '</span><span class="chip-text"><span class="chip-name">' + esc(state.context.name) + '</span><span class="chip-sub">' + esc(modeInfo(state.pub.identityMode).short) + '</span></span>' + icon('chevron');
    els.identityChip.setAttribute('aria-label', '当前身份：' + state.context.name + '，点击管理');
  }

  function heroIllustration() {
    return '<div class="hero-art" aria-hidden="true">' +
      '<div class="art-orbit art-orbit-one"></div><div class="art-orbit art-orbit-two"></div>' +
      '<div class="paper-stack">' +
        '<div class="paper paper-back"><span class="paper-fold"></span><i class="paper-line w40"></i><i class="paper-line w70"></i><i class="paper-line w55"></i></div>' +
        '<div class="paper paper-mid"><span class="paper-fold"></span><i class="paper-line w60"></i><i class="paper-line w35"></i><i class="paper-line w75"></i><i class="paper-line w45"></i></div>' +
        '<div class="paper paper-front"><span class="paper-tag">TODAY</span><span class="paper-fold"></span><i class="paper-title-line"></i><i class="paper-line w85"></i><i class="paper-line w65"></i><i class="paper-line w75"></i><i class="paper-line w40"></i>' +
          '<div class="paper-stamp"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>' +
        '</div>' +
        '<div class="art-pill art-pill-top"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 16V4M7.5 8.5L12 4l4.5 4.5M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"/></svg><span>已上传</span></div>' +
        '<div class="art-pill art-pill-bottom"><span class="pulse-dot"></span><span>已安全保存</span></div>' +
      '</div>' +
      '<span class="art-dots dots-a"></span><span class="art-dots dots-b"></span>' +
    '</div>';
  }

  function renderHero(info) {
    var pub = state.pub;
    var active = pub.tasks.filter(function (t) { return !isExpired(t); });
    var remaining = state.context.authenticated ? active.filter(function (t) { return !findMine(t.id); }).length : active.length;
    var html = '';
    if (state.context.authenticated) {
      var allDone = remaining === 0;
      html += '<div class="hero-copy hero-copy-authed">' +
        '<div class="hero-eyebrow"><span class="verified-dot">' + icon('check') + '</span><span>身份已就绪 · ' + esc(info.title) + '</span></div>' +
        '<h1>你好，<span class="hero-name">' + esc(state.context.name) + '</span>' + (allDone ? '<span class="hero-period">。</span>' : '') + '</h1>' +
        '<p class="hero-lead">' + (allDone ? '当前进行中的任务都已完成。记得留意后续新发布的任务。' : '还有 <strong>' + remaining + ' 项</strong>进行中的任务等待提交。选好文件，剩下的交给我们。') + '</p>' +
        '<div class="hero-actions">' +
          (allDone ? '<button type="button" class="btn btn-primary" data-action="refresh-all">' + icon('refresh') + '刷新任务</button>' : '<button type="button" class="btn btn-primary" data-action="scroll-tasks">查看待交任务' + icon('arrow') + '</button>') +
          '<span class="hero-note">' + icon('shield') + '提交前请确认文件无误</span>' +
        '</div>' +
      '</div>';
    } else {
      html += '<div class="hero-copy">' +
        '<div class="hero-eyebrow"><span class="eyebrow-mark"></span><span>' + esc(pub.className) + ' · 作业收集</span></div>' +
        '<h1>交作业，<br><span class="hero-em">也可以很轻松。</span></h1>' +
        '<p class="hero-lead">班长发布任务，你选好文件就能交。守住截止时间，也保护每一份提交。</p>' +
        '<div class="mode-callout">' +
          '<div class="mode-callout-head"><span class="mode-letter mode-' + esc(pub.identityMode) + '">方式 ' + esc(info.tag) + '</span><span class="mode-name">' + esc(info.title) + '</span></div>' +
          '<p>' + esc(modeHint(pub.identityMode, pub.allowOutside)) + '</p>' +
        '</div>' +
        '<div class="hero-actions">' +
          '<button type="button" class="btn btn-primary btn-lg" data-action="open-identity">' + (pub.identityMode === 'open' ? '选择姓名，开始提交' : '验证身份，开始提交') + icon('arrow') + '</button>' +
        '</div>' +
        '<div class="hero-trust"><span>' + icon('check') + '到期自动锁定</span><span>' + icon('check') + '提交记录随时可查</span><span>' + icon('check') + '文件仅本人与班长可见</span></div>' +
      '</div>';
    }
    html += heroIllustration();
    els.hero.innerHTML = '<div class="container"><div class="hero-inner">' + html + '</div></div>';
    els.hero.className = 'hero' + (state.context.authenticated ? ' hero-authed' : '');
  }

  function statusMeta(task, sub) {
    var expired = isExpired(task);
    if (expired) return { key: 'expired', label: '已截止', badge: sub ? '已提交' : '未提交' };
    if (sub) return { key: 'done', label: '已提交', badge: task.allowResubmit ? '可修改' : '仅一次' };
    return { key: 'todo', label: '待提交', badge: task.deadline ? '进行中' : '进行中' };
  }

  function renderWorkspace() {
    var pub = state.pub;
    var tasks = pub.tasks.slice().sort(function (a, b) {
      var ae = isExpired(a) ? 1 : 0, be = isExpired(b) ? 1 : 0;
      if (ae !== be) return ae - be;
      if (a.deadline && b.deadline) return Date.parse(a.deadline) - Date.parse(b.deadline);
      if (a.deadline) return -1;
      if (b.deadline) return 1;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    var html = '<div class="section-heading">' +
      '<div><p class="section-kicker">TASKS</p><h2>收集任务 <span class="count-pill">' + tasks.length + '</span></h2></div>' +
      '<div class="section-tools"><span class="updated-at">更新于 ' + esc(CC.formatShortDate(new Date(state.lastLoaded).toISOString())) + '</span><button type="button" class="btn btn-ghost btn-sm" data-action="refresh-all" id="refreshBtn">' + icon('refresh') + '刷新</button></div>' +
    '</div>';
    if (!tasks.length) {
      html += '<div class="empty-state"><div class="empty-icon">' + icon('inbox') + '</div><h3>暂时没有收集任务</h3><p>班长发布任务后会显示在这里，可以先刷新看看。</p><button type="button" class="btn btn-secondary" data-action="refresh-all">' + icon('refresh') + '刷新一下</button></div>';
    } else {
      html += '<div class="task-list">' + tasks.map(function (task, index) { return renderTaskCard(task, index); }).join('') + '</div>';
    }
    els.workspace.innerHTML = html;
    els.workspace.hidden = false;
    els.refreshBtn = $('refreshBtn');
  }

  function renderTaskCard(task, index) {
    var sub = findMine(task.id);
    var open = state.openTaskId === task.id;
    var status = statusMeta(task, sub);
    var cd = CC.countdown(task.deadline, now());
    var cls = 'task-card status-' + status.key + (open ? ' is-open' : '');
    var deadlineHtml = task.deadline
      ? '<span>' + icon('clock') + '<span data-countdown="' + esc(task.id) + '">' + (cd.expired ? '已于 ' + esc(CC.formatDate(task.deadline)) + ' 截止' : esc(CC.formatDate(task.deadline)) + ' 截止 · ' + esc(cd.text)) + '</span></span>'
      : '<span>' + icon('clock') + '不限截止时间</span>';
    var label = task.title + '，' + status.label + '，' + (task.deadline ? CC.formatDate(task.deadline) + ' 截止' : '不限截止时间');
    return '<article class="' + cls + '" data-task-card="' + esc(task.id) + '">' +
      '<button type="button" class="task-summary" data-action="toggle-task" data-task="' + esc(task.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="' + esc(label) + '">' +
        '<span class="task-number">' + String(index + 1).padStart(2, '0') + '</span>' +
        '<span class="task-main">' +
          '<span class="task-badges"><span class="status-pill status-' + status.key + '"><i class="status-dot"></i>' + esc(status.label) + '</span>' +
            (status.key === 'done' && task.allowResubmit ? '<span class="soft-badge">可修改</span>' : '') +
            (!task.deadline && !isExpired(task) ? '<span class="soft-badge">不限时</span>' : '') +
          '</span>' +
          '<span class="task-title">' + esc(task.title) + '</span>' +
          (task.desc ? '<span class="task-desc">' + esc(task.desc) + '</span>' : '') +
          '<span class="task-meta">' + deadlineHtml + '<span>' + icon('users') + '已收 ' + esc(state.pub.stats[task.id] || 0) + ' 份</span></span>' +
        '</span>' +
        '<span class="task-end"><span class="task-cta">' + (open ? '收起' : (status.key === 'expired' ? '查看' : status.key === 'done' ? '查看提交' : '去提交')) + '</span><span class="chevron">' + icon('chevron') + '</span></span>' +
      '</button>' +
      (open ? '<div class="task-detail">' + renderDetail(task, sub) + '</div>' : '') +
    '</article>';
  }

  function renderDetail(task, sub) {
    if (!state.context.authenticated) {
      return '<div class="gate-panel"><div class="gate-icon">' + icon('lock') + '</div><div class="gate-copy"><h3>先验证身份，再查看或提交</h3><p>你的提交记录按身份隔离保存，只有本人和班长可以查看。</p></div><button type="button" class="btn btn-primary" data-action="open-identity">' + (state.pub.identityMode === 'open' ? '选择姓名' : '验证身份') + icon('arrow') + '</button></div>';
    }
    if (isExpired(task)) {
      if (sub) {
        return '<div class="closed-banner">' + icon('lock') + '<div><strong>任务已截止</strong><span>你的提交已锁定，仍可查看与下载；不能再修改或撤回。</span></div></div>' + renderSubmission(task, sub, true);
      }
      return '<div class="expired-panel"><div class="empty-icon soft">' + icon('clock') + '</div><div><h3>这项任务已截止</h3><p>本次没有收到你的提交。如确实需要补交，请联系班长处理。</p></div></div>';
    }
    if (sub && state.editingTaskId !== task.id) return renderSubmission(task, sub, false);
    return renderForm(task, sub);
  }

  function fileRow(file) {
    var ext = CC.extLabel(file.name);
    var actions = '<a class="btn btn-ghost btn-sm" href="' + esc(file.url) + '" download>' + icon('download') + '下载</a>';
    if (file.inline) actions = '<a class="btn btn-ghost btn-sm" href="' + esc(file.url) + '?inline=1" target="_blank" rel="noopener">预览</a>' + actions;
    return '<li class="file-row"><span class="file-type file-type-' + esc(ext.slice(0, 3).toLowerCase()) + '">' + esc(ext) + '</span><span class="file-info"><span class="file-name">' + esc(file.name) + '</span><span class="file-size">' + esc(CC.formatBytes(file.size)) + '</span></span><span class="file-actions">' + actions + '</span></li>';
  }

  function renderSubmission(task, sub, locked) {
    var html = '<div class="submission-view">' +
      '<div class="success-strip"><span class="success-icon">' + icon('check') + '</span><div><strong>' + (sub.resubmits > 0 ? '提交已修改 ' + sub.resubmits + ' 次' : '提交成功，已安全保存') + '</strong><span>' + (sub.resubmits > 0 ? '最后更新 ' : '提交于 ') + esc(CC.formatDate(sub.updatedAt || sub.createdAt)) + ' · ' + esc(state.context.name) + '</span></div></div>';
    if (sub.note) {
      html += '<div class="note-block"><div class="note-label">' + esc(sub.noteLabel || '备注') + '</div><p class="note-text">' + esc(sub.note) + '</p></div>';
    }
    if (sub.files && sub.files.length) {
      html += '<div class="file-group"><div class="file-group-head"><span>已提交文件</span><span>' + sub.files.length + ' 个 · ' + esc(CC.formatBytes(sub.files.reduce(function (sum, f) { return sum + (f.size || 0); }, 0))) + '</span></div><ul class="file-list">' + sub.files.map(fileRow).join('') + '</ul></div>';
    } else {
      html += '<div class="no-files">' + icon('file') + '<span>本次仅提交了备注，没有上传附件。</span></div>';
    }
    if (!locked) {
      html += '<div class="detail-actions">';
      if (task.allowResubmit) {
        html += '<button type="button" class="btn btn-primary" data-action="edit-submission" data-task="' + esc(task.id) + '">重新提交 / 修改</button>' +
          '<button type="button" class="btn btn-ghost danger-text" data-action="unsend" data-task="' + esc(task.id) + '">' + icon('trash') + '撤回提交</button>' +
          '<span class="action-hint">截止前可修改或撤回；重新提交会替换当前全部内容。</span>';
      } else {
        html += '<span class="action-hint">' + icon('lock') + '这项任务仅允许提交一次，提交后不能重交或撤回。</span>';
      }
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function getDraft(taskId, sub) {
    if (!state.drafts[taskId]) state.drafts[taskId] = { note: sub ? (sub.note || '') : '', files: [], error: '' };
    return state.drafts[taskId];
  }

  function renderForm(task, sub) {
    var draft = getDraft(task.id, sub);
    var limits = state.pub.limits;
    var uploading = draft.files.some(function (f) { return f.status === 'uploading'; });
    var submitting = state.submittingTaskId === task.id;
    var ready = draft.files.filter(function (f) { return f.status === 'ready'; });
    var hasError = draft.files.some(function (f) { return f.status === 'error'; });
    var canSubmit = (ready.length > 0 || draft.note.trim().length > 0) && !uploading && !submitting;
    var html = '<form class="submission-form" data-submission-form="' + esc(task.id) + '" novalidate>';
    if (sub) {
      html += '<div class="replace-note">' + icon('refresh') + '<span>正在修改已提交的内容。重新提交会<strong>替换之前的全部文件和备注</strong>；不上传新文件则旧附件会被移除。</span></div>';
    }
    html += '<div class="field"><div class="field-head"><label for="note_' + esc(task.id) + '">' + esc(task.noteLabel || '备注') + '</label><span class="char-count" data-char-count="' + esc(task.id) + '">' + draft.note.length + '/300</span></div>' +
      '<textarea id="note_' + esc(task.id) + '" class="textarea" data-draft-note="' + esc(task.id) + '" maxlength="300" rows="3" placeholder="' + (task.noteLabel ? '填写' + esc(task.noteLabel) + '，也可以只填写备注不传文件' : '有什么想对班长说的？（选填，最多 300 字）') + '">' + esc(draft.note) + '</textarea></div>';
    html += '<div class="field"><div class="field-head"><span class="field-label">附件</span><span class="field-sub">' + (sub ? '新上传的附件' : '最多 ' + limits.maxFiles + ' 个') + '</span></div>';
    html += '<div class="dropzone' + (uploading ? ' is-uploading' : '') + '" data-dropzone="' + esc(task.id) + '">' +
      '<div class="drop-icon">' + icon('upload') + '</div>' +
      '<div class="drop-copy"><strong>' + (uploading ? '文件上传中，请稍候…' : '点击选择文件，或拖拽到此处') + '</strong><span>最多 ' + limits.maxFiles + ' 个文件 · 单个不超过 ' + esc(CC.formatBytes(limits.maxFileBytes)) + ' · 合计不超过 ' + esc(CC.formatBytes(limits.maxSubmissionBytes)) + '</span></div>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-action="pick-files" data-task="' + esc(task.id) + '"' + (uploading ? ' disabled' : '') + '>选择文件</button>' +
    '</div>';
    if (draft.files.length) {
      html += '<ul class="upload-list">' + draft.files.map(function (entry) {
        var ext = CC.extLabel(entry.name);
        var right = '';
        if (entry.status === 'uploading') right = '<span class="upload-state"><i class="spinner"></i>上传中</span>';
        else if (entry.status === 'ready') right = '<button type="button" class="file-remove" data-action="remove-draft-file" data-task="' + esc(task.id) + '" data-key="' + esc(entry.key) + '" aria-label="移除 ' + esc(entry.name) + '"' + (submitting ? ' disabled' : '') + '>✕</button>';
        else right = '<button type="button" class="file-remove" data-action="remove-draft-file" data-task="' + esc(task.id) + '" data-key="' + esc(entry.key) + '" aria-label="移除 ' + esc(entry.name) + '">✕</button>';
        return '<li class="upload-item state-' + entry.status + '"><span class="file-type file-type-' + esc(ext.slice(0, 3).toLowerCase()) + '">' + esc(ext) + '</span><span class="file-info"><span class="file-name">' + esc(entry.name) + '</span><span class="file-size">' + (entry.status === 'error' ? '<span class="upload-error">' + esc(entry.error || '上传失败，请移除后重试') + '</span>' : esc(CC.formatBytes(entry.size))) + '</span></span><span class="upload-end">' + right + '</span></li>';
      }).join('') + '</ul>';
    }
    html += '</div>';
    if (draft.error) html += '<div class="inline-alert" role="alert">' + icon('shield') + '<span>' + esc(draft.error) + '</span></div>';
    html += '<div class="form-actions">' +
      '<button type="submit" class="btn btn-primary" data-action="submit-task" data-task="' + esc(task.id) + '"' + (canSubmit ? '' : ' disabled') + '>' + (submitting ? '<i class="spinner"></i>正在提交…' : uploading ? '<i class="spinner"></i>等待上传完成…' : sub ? '确认重新提交' : '提交作业') + '</button>' +
      (sub ? '<button type="button" class="btn btn-secondary" data-action="cancel-edit" data-task="' + esc(task.id) + '"' + (submitting ? ' disabled' : '') + '>取消修改</button>' : '') +
      '<span class="form-privacy">' + icon('shield') + '提交后仅本人与班长可见</span>' +
    '</div></form>';
    return html;
  }

  function renderIdentityDialog() {
    var pub = state.pub, mode = pub.identityMode, info = modeInfo(mode), a = state.auth;
    var html = '';
    if (state.context.authenticated) {
      html += '<div class="dialog-head"><div><p class="dialog-kicker">当前身份</p><h2 id="identityTitle">你好，' + esc(state.context.name) + '</h2></div><button type="button" class="icon-btn" data-action="close-identity" aria-label="关闭">✕</button></div>' +
        '<div class="dialog-body">' +
          '<div class="identity-card"><span class="avatar avatar-lg">' + esc(initial(state.context.name)) + '</span><div class="identity-meta"><strong>' + esc(state.context.name) + '</strong><span>' + esc(info.title) + '</span></div><span class="verified-chip">' + icon('check') + '已识别</span></div>' +
          '<p class="dialog-hint">' + esc(info.desc) + '</p>';
      if (mode === 'open') {
        if (state.context.canRename) {
          html += '<form class="rename-form" id="renameForm"><label for="renameInput">我的称呼</label><div class="input-row"><input id="renameInput" class="input" name="name" type="text" maxlength="30" autocomplete="name" value="' + esc(state.context.name) + '" required><button type="submit" class="btn btn-secondary" data-action="rename"' + (a.busy ? ' disabled' : '') + '>' + (a.busy ? '保存中…' : '保存称呼') + '</button></div><p class="field-helper">还没有提交记录，可以随时修改称呼；提交后将锁定。</p></form>';
        } else {
          html += '<div class="info-strip">' + icon('lock') + '<span>你已经有了提交记录，称呼已锁定。如需更正姓名，请联系班长。</span></div>';
        }
      }
      if (a.error) html += '<div class="inline-alert" role="alert">' + icon('shield') + '<span>' + esc(a.error) + '</span></div>';
      html += '<div class="info-strip subtle">' + icon('shield') + '<span>身份保存在本机受保护的 Cookie 中。更换设备或清除浏览器数据后，需要重新验证。</span></div>' +
        '</div>' +
        '<div class="dialog-actions split"><button type="button" class="btn btn-ghost danger-text" data-action="leave"' + (a.busy ? ' disabled' : '') + '>' + (mode === 'class' ? '解除本机绑定' : '退出当前身份') + '</button><button type="button" class="btn btn-secondary" data-action="close-identity">完成</button></div>';
      els.identityDialog.innerHTML = html;
      return;
    }
    html += '<div class="dialog-head"><div><p class="dialog-kicker">身份验证 · 方式 ' + esc(info.tag) + '</p><h2 id="identityTitle">' + esc(info.title) + '</h2></div><button type="button" class="icon-btn" data-action="close-identity" aria-label="关闭">✕</button></div>' +
      '<div class="dialog-body">';
    if (a.error) html += '<div class="inline-alert" role="alert">' + icon('shield') + '<span>' + esc(a.error) + '</span></div>';
    if (mode === 'code') {
      html += '<p class="dialog-hint">' + esc(info.desc) + '</p>' +
        '<form id="identityForm"><label for="codeInput" class="field-label">每人专属码</label><input id="codeInput" class="input input-code" type="text" name="code" inputmode="text" maxlength="24" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" required autofocus>' +
        '<p class="field-helper">不区分大小写和分隔符。专属码由班长单独发给你，不要转给他人。</p>' +
        '<button type="submit" class="btn btn-primary btn-block btn-lg" data-action="code-login"' + (a.busy ? ' disabled' : '') + '>' + (a.busy ? '<i class="spinner"></i>正在验证…' : '验证并进入') + '</button></form>';
    } else if (mode === 'class') {
      if (!a.students) {
        html += '<p class="dialog-hint">' + esc(info.desc) + '</p>' +
          '<form id="identityForm"><label for="classCodeInput" class="field-label">班级码</label><input id="classCodeInput" class="input input-code" type="text" name="code" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="输入班长提供的班级码" value="' + esc(a.classCode) + '" required autofocus>' +
          '<p class="field-helper">班级码只用于确认班级成员身份，不会与单个同学绑定。</p>' +
          '<button type="submit" class="btn btn-primary btn-block btn-lg" data-action="class-verify"' + (a.busy ? ' disabled' : '') + '>' + (a.busy ? '<i class="spinner"></i>正在验证…' : '下一步：选择我的姓名') + icon('arrow') + '</button></form>';
      } else {
        html += '<div class="step-banner"><span class="step-icon">' + icon('check') + '</span><div><strong>班级码验证通过</strong><span>请选择你的姓名，绑定后将自动进入</span></div><button type="button" class="link-btn" data-action="class-back">更换班级码</button></div>';
        if (!a.students.length) {
          html += '<div class="mini-empty">' + icon('users') + '<strong>班级名单还是空的</strong><p>请联系班长先导入名单，再来绑定。</p></div>';
        } else {
          html += '<div class="roster-grid">' + a.students.map(function (student) {
            return '<button type="button" class="roster-button" data-action="class-join" data-student="' + esc(student.id) + '" data-name="' + esc(student.name) + '"' + (student.bound || a.busy ? ' disabled' : '') + '><span class="avatar avatar-md">' + esc(initial(student.name)) + '</span><span class="roster-name">' + esc(student.name) + '</span><span class="roster-state">' + (student.bound ? '已绑定' : '选择我') + '</span></button>';
          }).join('') + '</div>';
          html += '<p class="field-helper">每台设备在同一时间只能绑定一位同学。如果姓名显示“已绑定”，说明已在其他设备登录；更换设备请联系班长重置绑定。</p>';
        }
      }
    } else {
      if (a.loadingRoster) {
        html += '<div class="mini-empty"><i class="spinner spinner-lg"></i><strong>正在加载班级名单…</strong></div>';
      } else if (a.roster === null) {
        html += '<p class="dialog-hint">' + esc(info.desc) + '</p><button type="button" class="btn btn-primary btn-block" data-action="load-roster">重新加载名单</button>';
      } else {
        html += '<p class="dialog-hint">' + esc(info.desc) + '</p>';
        if (a.roster.length) {
          html += '<div class="roster-grid">' + a.roster.map(function (name, index) {
            return '<button type="button" class="roster-button" data-action="open-select" data-name="' + esc(name) + '"' + (a.busy ? ' disabled' : '') + '><span class="avatar avatar-md avatar-tone-' + (index % 4) + '">' + esc(initial(name)) + '</span><span class="roster-name">' + esc(name) + '</span><span class="roster-arrow">' + icon('arrow') + '</span></button>';
          }).join('') + '</div>';
        } else if (!a.allowOutside) {
          html += '<div class="mini-empty">' + icon('users') + '<strong>班级名单还是空的</strong><p>请联系班长先导入名单，再来选择。</p></div>';
        } else {
          html += '<div class="mini-empty compact">' + icon('users') + '<strong>班级还没有导入名单</strong><p>可以直接输入自己的姓名开始。</p></div>';
        }
        if (a.allowOutside) {
          html += '<form id="openManualForm" class="manual-name-form' + (a.roster.length ? ' with-divider' : '') + '"><label for="openNameInput" class="field-label">' + (a.roster.length ? '不在名单上？输入你的姓名' : '你的姓名') + '</label><div class="input-row"><input id="openNameInput" class="input" type="text" name="name" maxlength="30" autocomplete="name" placeholder="请输入姓名" required><button type="submit" class="btn btn-secondary" data-action="open-select-manual"' + (a.busy ? ' disabled' : '') + '>开始</button></div>' +
            (a.roster.length ? '<p class="field-helper">直接输入的姓名仅作为自报称呼，以独立访客身份提交，不会匹配到名单中的同学。</p>' : '') + '</form>';
        }
        if (pub.identityMode === 'open') {
          html += '<div class="privacy-note">' + icon('shield') + '<span>直接选名模式不验证身份，姓名仅作为自报称呼。适合诚实提交的班级；如需严格区分提交人，请让班长切换为专属码或班级码模式。</span></div>';
        }
      }
    }
    html += '</div>';
    els.identityDialog.innerHTML = html;
  }

  function openIdentityDialog() {
    if (els.identityDialog.open) return;
    state.auth = { busy: false, error: '', classCode: '', students: null, roster: null, allowOutside: state.pub.allowOutside, loadingRoster: false };
    renderIdentityDialog();
    els.identityDialog.showModal();
    if (!state.context.authenticated && state.pub.identityMode === 'open') loadOpenRoster();
    focusDialogInput();
  }

  function focusDialogInput() {
    if (!els.identityDialog.open) return;
    var target = els.identityDialog.querySelector('[data-autofocus], input:not([disabled]), textarea:not([disabled])');
    if (target) { try { target.focus(); if (target.select) target.select(); } catch (error) {} }
  }

  async function loadOpenRoster() {
    var a = state.auth;
    a.loadingRoster = true; a.error = ''; a.roster = null;
    renderIdentityDialog();
    try {
      var result = await api('/api/student/open/roster');
      if (!els.identityDialog.open) return;
      a.roster = result.names || [];
      a.allowOutside = Boolean(result.allowOutside);
      a.loadingRoster = false;
      renderIdentityDialog();
    } catch (error) {
      if (!els.identityDialog.open) return;
      a.loadingRoster = false; a.roster = null; a.error = error.message || '名单加载失败';
      if (error.code === 'MODE_MISMATCH') { await load(); if (els.identityDialog.open) closeIdentityDialog(); return; }
      renderIdentityDialog();
    }
  }

  function closeIdentityDialog() {
    if (els.identityDialog.open) els.identityDialog.close();
    state.auth.busy = false;
  }

  async function identityAction(action, detail) {
    if (state.auth.busy) return;
    var a = state.auth;
    a.busy = true; a.error = '';
    if (action !== 'class-verify' && action !== 'class-join') a.classCode = '';
    if (action === 'class-join') a.classCode = detail.classCode || a.classCode;
    renderIdentityDialog();
    if (action === 'leave') { a.busy = false; renderIdentityDialog(); return; }
    try {
      var result;
      if (action === 'code-login') {
        result = await api('/api/student/code-login', { method: 'POST', json: { code: detail.value } });
      } else if (action === 'class-verify') {
        a.classCode = detail.value;
        result = await api('/api/student/class/verify', { method: 'POST', json: { code: detail.value } });
        a.students = result.students || [];
      } else if (action === 'class-join') {
        result = await api('/api/student/class/join', { method: 'POST', json: { code: a.classCode, studentId: detail.studentId } });
      } else if (action === 'open-select') {
        result = await api('/api/student/select', { method: 'POST', json: { name: detail.name } });
      } else if (action === 'open-select-manual') {
        result = await api('/api/student/select', { method: 'POST', json: { name: detail.value } });
      } else if (action === 'rename') {
        result = await api('/api/student/select', { method: 'POST', json: { name: detail.value } });
      }
      a.busy = false;
      if (action === 'class-verify') {
        a.students = result.students || [];
        a.error = '';
        renderIdentityDialog();
        return;
      }
      if (action === 'rename') {
        await load();
        state.auth.error = '';
        renderIdentityDialog();
        focusDialogInput();
        CC.toast('称呼已更新为 ' + result.name, 'success');
        return;
      }
      closeIdentityDialog();
      await load({ toast: '验证成功，欢迎 ' + result.name + '！' });
    } catch (error) {
      a.busy = false;
      a.error = error.message || '操作失败，请稍后重试';
      if (error.code === 'MODE_MISMATCH') {
        a.students = null; a.roster = null; a.classCode = '';
        await load();
      }
      if (els.identityDialog.open) { renderIdentityDialog(); focusDialogInput(); }
      if (a.error) CC.toast(a.error, 'error');
    }
  }

  async function leaveIdentity() {
    var mode = state.pub.identityMode;
    var ok = await CC.confirm({
      title: mode === 'class' ? '解除本机绑定？' : '退出当前身份？',
      message: mode === 'class' ? '解除后本机不再保留“' + state.context.name + '”的绑定状态，可以重新绑定；已有提交记录不会删除。' : '退出后需要重新验证身份，已有的提交记录仍会保留。',
      confirmText: mode === 'class' ? '解除绑定' : '退出身份', cancelText: '留在当前身份', danger: true
    });
    if (!ok || state.auth.busy) return;
    state.auth.busy = true; state.auth.error = '';
    renderIdentityDialog();
    try {
      await api('/api/student/leave', { method: 'POST', json: {} });
      cleanupAllDrafts(false);
      closeIdentityDialog();
      await load({ toast: '已解除当前身份' });
    } catch (error) {
      state.auth.busy = false; state.auth.error = error.message || '操作失败';
      if (els.identityDialog.open) renderIdentityDialog();
    }
  }

  function cleanupAllDrafts(deleteReady) {
    Object.keys(state.drafts).forEach(function (taskId) { cleanupDraft(taskId, Boolean(deleteReady)); });
    state.editingTaskId = null;
  }

  function cleanupDraft(taskId, deleteReady) {
    var draft = state.drafts[taskId];
    if (!draft) return;
    draft.files.forEach(function (entry) {
      var controller = state.controllers[entry.key];
      if (controller) { try { controller.abort(); } catch (error) {} delete state.controllers[entry.key]; }
      if (deleteReady && entry.status === 'ready' && entry.serverId) {
        api('/api/uploads/' + encodeURIComponent(entry.serverId), { method: 'DELETE' }).catch(function () {});
      }
      entry.file = null;
    });
    delete state.drafts[taskId];
    if (state.editingTaskId === taskId) state.editingTaskId = null;
  }

  function discardCurrentDraft(taskId) {
    cleanupDraft(taskId, true);
  }

  function startEdit(taskId) {
    var task = findTask(taskId), sub = findMine(taskId);
    if (!task || sub && !task.allowResubmit || isExpired(task)) return;
    if (state.editingTaskId && state.editingTaskId !== taskId) discardCurrentDraft(state.editingTaskId);
    state.editingTaskId = taskId;
    state.openTaskId = taskId;
    if (!state.drafts[taskId]) state.drafts[taskId] = { note: sub ? (sub.note || '') : '', files: [], error: '' };
    render();
    scrollCardIntoView(taskId);
    var textarea = document.querySelector('[data-draft-note="' + taskId + '"]');
    if (textarea) textarea.focus();
  }

  function scrollCardIntoView(taskId) {
    var card = document.querySelector('[data-task-card="' + taskId + '"]');
    if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function handleFiles(fileList) {
    var taskId = state.editingTaskId || (state.openTaskId && document.querySelector('.submission-form[data-submission-form]') ? state.openTaskId : null);
    if (!taskId) return;
    state.editingTaskId = taskId;
    var task = findTask(taskId);
    if (!task || isExpired(task)) { CC.toast('任务已截止，无法上传文件', 'error'); return; }
    var draft = state.drafts[taskId];
    if (!draft) return;
    var limits = state.pub.limits;
    var files = Array.from(fileList || []);
    var active = draft.files.filter(function (f) { return f.status !== 'error'; });
    var total = active.reduce(function (sum, f) { return sum + f.size; }, 0);
    var accepted = [];
    var notice = '';
    files.forEach(function (file) {
      if (active.length >= limits.maxFiles) { notice = '最多上传 ' + limits.maxFiles + ' 个文件'; return; }
      if (!file.size) { notice = '已跳过空文件：' + file.name; return; }
      if (file.size > limits.maxFileBytes) { notice = '“' + file.name + '”超过单文件上限 ' + CC.formatBytes(limits.maxFileBytes); return; }
      if (total + file.size > limits.maxSubmissionBytes) { notice = '文件总大小不能超过 ' + CC.formatBytes(limits.maxSubmissionBytes); return; }
      var key = 'up_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      var entry = { key: key, name: file.name, size: file.size, mime: file.type || 'application/octet-stream', status: 'uploading', error: '', serverId: '', file: file };
      draft.files.push(entry);
      active.push(entry);
      total += file.size;
      accepted.push(entry);
    });
    if (els.filePicker) els.filePicker.value = '';
    draft.error = '';
    if (notice) CC.toast(notice, 'error');
    if (!accepted.length) return;
    render();
    await Promise.all(accepted.map(function (entry) { return uploadEntry(taskId, entry); }));
  }

  function compressImage(file) {
    if (!/^image\/(?:jpeg|png|webp|bmp)$/i.test(file.type || '') || file.size <= 220 * 1024) {
      return Promise.resolve(file);
    }
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      var settled = false;
      function finish(result) {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        resolve(result);
      }
      img.onload = function () {
        try {
          var scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
          var width = Math.max(1, Math.round(img.naturalWidth * scale));
          var height = Math.max(1, Math.round(img.naturalHeight * scale));
          var canvas = document.createElement('canvas');
          canvas.width = width; canvas.height = height;
          var ctx = canvas.getContext('2d');
          if (!ctx) { finish(file); return; }
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          canvas.toBlob(function (blob) {
            if (!blob || blob.size >= file.size) { finish(file); return; }
            try {
              var name = String(file.name || 'image').replace(/\.[^.]+$/, '') + '.jpg';
              finish(new File([blob], name, { type: 'image/jpeg', lastModified: Date.now() }));
            } catch (error) { finish(file); }
          }, 'image/jpeg', 0.82);
        } catch (error) { finish(file); }
      };
      img.onerror = function () { finish(file); };
      img.src = url;
    });
  }

  async function uploadEntry(taskId, entry) {
    var controller = new AbortController();
    state.controllers[entry.key] = controller;
    try {
      // 手机截图动辄数 MB：先在浏览器本地压缩，再流式上传；失败或不划算时保留原文件。
      var optimized = await compressImage(entry.file);
      if (controller.signal.aborted) return;
      var stillDraft = state.drafts[taskId];
      if (!stillDraft || stillDraft.files.indexOf(entry) < 0) return;
      if (optimized !== entry.file) {
        entry.file = optimized;
        entry.name = optimized.name;
        entry.size = optimized.size;
        entry.mime = optimized.type;
        render();
      }
      var created = await api('/api/uploads', { method: 'POST', json: { taskId: taskId, name: entry.name, size: entry.size, mime: entry.mime }, signal: controller.signal });
      entry.serverId = created.upload.id;
      await api('/api/uploads/' + encodeURIComponent(entry.serverId) + '/content', { method: 'PUT', raw: entry.file, headers: { 'Content-Type': entry.mime || 'application/octet-stream' }, signal: controller.signal });
      entry.file = null;
      var current = state.drafts[taskId];
      if (!current || current.files.indexOf(entry) < 0) {
        api('/api/uploads/' + encodeURIComponent(entry.serverId), { method: 'DELETE' }).catch(function () {});
        return;
      }
      entry.status = 'ready';
      entry.error = '';
    } catch (error) {
      entry.file = null;
      if (error.code === 'ABORTED') return;
      var still = state.drafts[taskId];
      if (still && still.files.indexOf(entry) >= 0) {
        entry.status = 'error';
        entry.error = error.message || '上传失败，请重试';
        if (entry.serverId) {
          api('/api/uploads/' + encodeURIComponent(entry.serverId), { method: 'DELETE' }).catch(function () {});
          entry.serverId = '';
        }
      }
      if (error.code === 'DEADLINE_PASSED' || error.code === 'TASK_CLOSED' || error.code === 'IDENTITY_REQUIRED' || error.code === 'RESUBMIT_NOT_ALLOWED') {
        CC.toast(error.message, 'error');
        delete state.controllers[entry.key];
        await load();
        return;
      }
    } finally {
      delete state.controllers[entry.key];
    }
    if (state.drafts[taskId] && $('workspace')) render();
  }

  function removeDraftFile(taskId, key) {
    var draft = state.drafts[taskId];
    if (!draft) return;
    for (var i = 0; i < draft.files.length; i++) {
      var entry = draft.files[i];
      if (entry.key !== key) continue;
      if (entry.status === 'uploading') return;
      if (entry.status === 'ready' && entry.serverId) api('/api/uploads/' + encodeURIComponent(entry.serverId), { method: 'DELETE' }).catch(function () {});
      draft.files.splice(i, 1);
      draft.error = '';
      render();
      return;
    }
  }

  async function submitTask(taskId) {
    if (state.submittingTaskId) return;
    var task = findTask(taskId);
    if (!task) return;
    if (isExpired(task)) { CC.toast('任务已截止，无法提交', 'error'); await load(); return; }
    var draft = state.drafts[taskId];
    if (!draft) return;
    if (draft.files.some(function (f) { return f.status === 'uploading'; })) { CC.toast('还有文件正在上传，请稍候', 'info'); return; }
    var ready = draft.files.filter(function (f) { return f.status === 'ready'; });
    var note = draft.note;
    if (!ready.length && !note.trim()) { draft.error = '请至少上传一个文件或填写备注后再提交'; render(); return; }
    state.submittingTaskId = taskId;
    draft.error = '';
    render();
    try {
      var result = await api('/api/submissions', { method: 'POST', json: { taskId: taskId, note: note, uploadIds: ready.map(function (f) { return f.serverId || f.id; }) } });
      draft.files.forEach(function (entry) { entry.file = null; });
      delete state.drafts[taskId];
      if (state.editingTaskId === taskId) state.editingTaskId = null;
      state.submittingTaskId = null;
      state.openTaskId = taskId;
      await load({ toast: result.updated ? '修改已保存，提交已更新' : '提交成功，已安全保存' });
      scrollCardIntoView(taskId);
    } catch (error) {
      state.submittingTaskId = null;
      if (error.code === 'DEADLINE_PASSED' || error.code === 'TASK_CLOSED' || error.code === 'IDENTITY_REQUIRED' || error.code === 'RESUBMIT_NOT_ALLOWED') {
        delete state.drafts[taskId];
        if (state.editingTaskId === taskId) state.editingTaskId = null;
        CC.toast(error.message || '提交失败', 'error');
        await load();
        return;
      }
      var current = state.drafts[taskId] || draft;
      current.error = error.message || '提交失败，请稍后重试';
      render();
      CC.toast(current.error, 'error');
    }
  }

  async function unsend(taskId) {
    var sub = findMine(taskId);
    if (!sub) return;
    var ok = await CC.confirm({ title: '撤回这份提交？', message: '撤回后，你提交的文件和备注将从服务器移除，无法恢复。你仍可在截止前重新提交。', confirmText: '确认撤回', cancelText: '保留提交', danger: true });
    if (!ok) return;
    try {
      await api('/api/submissions/unsend', { method: 'POST', json: { id: sub.id } });
      if (state.editingTaskId === taskId) { delete state.drafts[taskId]; state.editingTaskId = null; }
      await load({ toast: '已撤回本次提交' });
    } catch (error) {
      CC.toast(error.message || '撤回失败，请稍后重试', 'error');
      if (error.code === 'DEADLINE_PASSED' || error.code === 'TASK_CLOSED' || error.code === 'IDENTITY_REQUIRED' || error.code === 'UNSEND_NOT_ALLOWED') await load();
    }
  }

  function tick() {
    if (!state.pub) return;
    var changed = false;
    state.pub.tasks.forEach(function (task) {
      var expiredNow = isExpired(task);
      if (Boolean(state.expiredMap[task.id]) !== expiredNow) { changed = true; state.expiredMap[task.id] = expiredNow; }
    });
    if (changed) { load({ silent: true }); return; }
    document.querySelectorAll('[data-countdown]').forEach(function (node) {
      var task = findTask(node.getAttribute('data-countdown'));
      if (!task || !task.deadline) return;
      var cd = CC.countdown(task.deadline, now());
      node.textContent = cd.expired ? '已截止 · ' + CC.formatDate(task.deadline) : CC.formatDate(task.deadline) + ' 截止 · ' + cd.text;
    });
  }

  function bind() {
    els.identityChip.addEventListener('click', openIdentityDialog);
    var dialog = els.identityDialog;
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) { if (!state.auth.busy) closeIdentityDialog(); return; }
      var target = event.target.closest('[data-action]');
      if (!target) return;
      var action = target.getAttribute('data-action');
      if (action === 'close-identity') closeIdentityDialog();
      else if (action === 'leave') leaveIdentity();
      else if (action === 'class-back') { state.auth.students = null; state.auth.error = ''; renderIdentityDialog(); focusDialogInput(); }
      else if (action === 'load-roster') loadOpenRoster();
      else if (action === 'class-join') identityAction('class-join', { studentId: target.getAttribute('data-student'), classCode: state.auth.classCode });
      else if (action === 'open-select') identityAction('open-select', { name: target.getAttribute('data-name') });
    });
    dialog.addEventListener('submit', function (event) {
      event.preventDefault();
      var form = event.target;
      var submitter = event.submitter || form.querySelector('[type="submit"]');
      var action = submitter ? submitter.getAttribute('data-action') : '';
      if (action === 'code-login') { var code = form.querySelector('[name="code"]').value; if (!code.trim()) { CC.toast('请输入专属码', 'error'); return; } identityAction('code-login', { value: code.trim() }); }
      else if (action === 'class-verify') { var cls = form.querySelector('[name="code"]').value; if (!cls.trim()) { CC.toast('请输入班级码', 'error'); return; } if (!state.auth.busy) { state.auth.classCode = cls.trim(); identityAction('class-verify', { value: cls.trim() }); } }
      else if (action === 'open-select-manual') { var nameInput = form.querySelector('[name="name"]'); var name = nameInput ? nameInput.value.trim() : ''; if (!name) { CC.toast('请输入你的姓名', 'error'); return; } identityAction('open-select-manual', { value: name }); }
      else if (form.id === 'renameForm') { var rename = form.querySelector('[name="name"]').value.trim(); if (!rename) { CC.toast('称呼不能为空', 'error'); return; } identityAction('rename', { value: rename }); }
    });
    dialog.addEventListener('cancel', function (event) { if (state.auth.busy) event.preventDefault(); else state.auth.busy = false; });
    els.hero.addEventListener('click', handleWorkspaceClick);
    els.workspace.addEventListener('click', handleWorkspaceClick);
    els.workspace.addEventListener('submit', function (event) {
      var form = event.target;
      if (form && form.matches && form.matches('[data-submission-form]')) {
        event.preventDefault();
        submitTask(form.getAttribute('data-submission-form'));
      }
    });
    els.workspace.addEventListener('input', function (event) {
      var target = event.target;
      if (!target.matches('[data-draft-note]')) return;
      var taskId = target.getAttribute('data-draft-note');
      var draft = state.drafts[taskId];
      if (!draft) return;
      draft.note = target.value;
      draft.error = '';
      var counter = document.querySelector('[data-char-count="' + taskId + '"]');
      if (counter) counter.textContent = target.value.length + '/300';
      var button = document.querySelector('[data-action="submit-task"][data-task="' + taskId + '"]');
      if (button && !state.submittingTaskId) {
        var uploading = draft.files.some(function (f) { return f.status === 'uploading'; });
        var ready = draft.files.some(function (f) { return f.status === 'ready'; });
        button.disabled = uploading || !(ready || target.value.trim().length > 0);
      }
    });
    els.workspace.addEventListener('dragover', function (event) {
      var zone = event.target.closest ? event.target.closest('.dropzone') : null;
      if (!zone) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      zone.classList.add('is-dragging');
    });
    els.workspace.addEventListener('dragleave', function (event) {
      var zone = event.target.closest ? event.target.closest('.dropzone') : null;
      if (!zone) return;
      if (!event.relatedTarget || !zone.contains(event.relatedTarget)) zone.classList.remove('is-dragging');
    });
    els.workspace.addEventListener('drop', function (event) {
      var zone = event.target.closest ? event.target.closest('.dropzone') : null;
      if (!zone) return;
      event.preventDefault();
      zone.classList.remove('is-dragging');
      if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length) handleFiles(event.dataTransfer.files);
    });
    els.filePicker.addEventListener('change', function () { if (els.filePicker.files && els.filePicker.files.length) handleFiles(els.filePicker.files); });
    document.addEventListener('paste', function (event) {
      if (!state.editingTaskId || (els.identityDialog && els.identityDialog.open)) return;
      var files = event.clipboardData && event.clipboardData.files;
      if (!files || !files.length) return;
      event.preventDefault();
      CC.toast('已添加粘贴的图片', 'info');
      handleFiles(files);
    });
  }

  function handleWorkspaceClick(event) {
    var target = event.target.closest('[data-action]');
    if (!target) return;
    var action = target.getAttribute('data-action');
    if (action === 'open-identity') openIdentityDialog();
    else if (action === 'reload-page') location.reload();
    else if (action === 'refresh-all') load({ toast: '任务列表已刷新', kind: 'success' });
    else if (action === 'scroll-tasks') { els.workspace.scrollIntoView({ behavior: 'smooth', block: 'start' }); var first = els.workspace.querySelector('.task-card.status-todo, .task-card.status-expired'); if (first && !state.openTaskId) { var btn = first.querySelector('[data-action="toggle-task"]'); if (btn) { btn.click(); } } }
    else if (action === 'toggle-task') {
      var id = target.getAttribute('data-task');
      if (state.openTaskId === id) { state.openTaskId = null; render(); return; }
      if (state.editingTaskId && state.editingTaskId !== id) discardCurrentDraft(state.editingTaskId);
      state.openTaskId = id;
      var openedTask = findTask(id), openedSub = findMine(id);
      if (state.context.authenticated && openedTask && !openedSub && !isExpired(openedTask)) {
        state.editingTaskId = id;
        if (!state.drafts[id]) state.drafts[id] = { note: '', files: [], error: '' };
      }
      render();
    } else if (action === 'edit-submission') startEdit(target.getAttribute('data-task'));
    else if (action === 'cancel-edit') { var cancelId = target.getAttribute('data-task'); discardCurrentDraft(cancelId); render(); }
    else if (action === 'unsend') unsend(target.getAttribute('data-task'));
    else if (action === 'pick-files') els.filePicker.click();
    else if (action === 'remove-draft-file') removeDraftFile(target.getAttribute('data-task'), target.getAttribute('data-key'));
    else if (action === 'submit-task') submitTask(target.getAttribute('data-task'));
  }

  function init() {
    els.brandClass = $('brandClass'); els.brandSub = $('brandSub'); els.identityChip = $('identityChip');
    els.hero = $('hero'); els.workspace = $('workspace'); els.identityDialog = $('identityDialog'); els.filePicker = $('filePicker');
    els.workspace.innerHTML = '<div class="loading-state"><i class="spinner spinner-lg"></i><span>正在打开收集箱…</span></div>';
    els.workspace.hidden = false;
    bind();
    load();
    tickTimer = setInterval(tick, 30000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
