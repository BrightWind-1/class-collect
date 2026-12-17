(function () {
  'use strict';
  var csrfToken = '';
  var toastTimer = null;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function setCsrf(token) { csrfToken = token || ''; }
  function getCsrf() { return csrfToken; }

  async function api(path, options) {
    var opts = options || {};
    var method = (opts.method || 'GET').toUpperCase();
    var headers = Object.assign({}, opts.headers || {});
    var body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.raw !== undefined) {
      body = opts.raw;
    }
    if (method !== 'GET' && method !== 'HEAD') headers['X-CC-Request'] = '1';
    if (csrfToken && !opts.noCsrf && method !== 'GET' && method !== 'HEAD') headers['X-CSRF-Token'] = csrfToken;
    var res;
    try {
      res = await fetch(path, { method: method, headers: headers, body: body, credentials: 'same-origin', cache: 'no-store', signal: opts.signal });
    } catch (networkError) {
      var aborted = networkError && networkError.name === 'AbortError';
      var offline = new Error(aborted ? '已取消' : '无法连接服务器，请检查网络后重试');
      offline.code = aborted ? 'ABORTED' : 'NETWORK_ERROR';
      offline.status = 0;
      throw offline;
    }
    var text = await res.text();
    var data = null;
    if (text) {
      try { data = JSON.parse(text); } catch (parseError) { data = null; }
    }
    if (!res.ok) {
      var err = new Error((data && data.error) || ('请求失败（HTTP ' + res.status + '）'));
      err.status = res.status;
      err.code = (data && data.code) || 'HTTP_' + res.status;
      throw err;
    }
    return data == null ? {} : data;
  }

  function toast(message, kind) {
    var el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.className = 'toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.className = 'toast toast-' + (kind || 'info') + ' is-visible';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, kind === 'error' ? 4200 : 2800);
  }

  function confirmAction(options) {
    var opts = options || {};
    var title = opts.title || '请确认操作';
    var message = opts.message || '';
    var confirmText = opts.confirmText || '确定';
    var cancelText = opts.cancelText || '取消';
    var danger = Boolean(opts.danger);
    var host = document.getElementById('confirmHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'confirmHost';
      document.body.appendChild(host);
    }
    return new Promise(function (resolve) {
      host.innerHTML =
        '<dialog class="dialog cc-confirm" aria-labelledby="ccConfirmTitle">' +
          '<div class="dialog-head">' +
            '<h2 id="ccConfirmTitle">' + esc(title) + '</h2>' +
            '<button type="button" class="icon-btn" data-confirm-cancel aria-label="关闭">✕</button>' +
          '</div>' +
          '<div class="dialog-body"><p class="confirm-message">' + esc(message) + '</p></div>' +
          '<div class="dialog-actions">' +
            '<button type="button" class="btn btn-secondary" data-confirm-cancel>' + esc(cancelText) + '</button>' +
            '<button type="button" class="btn ' + (danger ? 'btn-danger' : 'btn-primary') + '" data-confirm-ok>' + esc(confirmText) + '</button>' +
          '</div>' +
        '</dialog>';
      var dialog = host.querySelector('dialog');
      var settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        if (dialog.open) dialog.close();
        host.innerHTML = '';
        resolve(value);
      }
      host.querySelector('[data-confirm-ok]').addEventListener('click', function () { finish(true); });
      var cancelButtons = host.querySelectorAll('[data-confirm-cancel]');
      for (var i = 0; i < cancelButtons.length; i++) cancelButtons[i].addEventListener('click', function () { finish(false); });
      dialog.addEventListener('cancel', function (event) { event.preventDefault(); finish(false); });
      dialog.addEventListener('click', function (event) { if (event.target === dialog) finish(false); });
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else finish(window.confirm(message));
    });
  }

  async function copyText(text) {
    var value = String(text == null ? '' : text);
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch (error) { /* fall through to legacy path */ }
    var area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', 'readonly');
    area.className = 'sr-only';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
    document.body.removeChild(area);
    if (!ok) throw new Error('复制失败，请手动选择复制');
    return true;
  }

  async function downloadFile(path, fallbackName) {
    var res;
    try { res = await fetch(path, { credentials: 'same-origin', cache: 'no-store' }); }
    catch (networkError) { var offlineError = new Error('无法连接服务器，下载失败'); offlineError.code = 'NETWORK_ERROR'; throw offlineError; }
    if (!res.ok) {
      var message = '下载失败（HTTP ' + res.status + '）';
      var code = 'HTTP_' + res.status;
      try { var data = await res.json(); if (data && data.error) message = data.error; if (data && data.code) code = data.code; } catch (parseError) { /* not JSON */ }
      var downloadError = new Error(message); downloadError.status = res.status; downloadError.code = code; throw downloadError;
    }
    var disposition = res.headers.get('Content-Disposition') || '';
    var name = fallbackName || 'download';
    var star = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (star) { try { name = decodeURIComponent(star[1]); } catch (error) { /* keep fallback */ } }
    else { var plain = disposition.match(/filename="([^"]+)"/i); if (plain) name = plain[1]; }
    var blob = await res.blob();
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url; link.download = name; link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
    return { size: blob.size, name: name };
  }

  function formatDate(value) {
    if (!value) return '未设置';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '时间格式无效';
    return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  }

  function formatShortDate(value) {
    if (!value) return '—';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  }

  function formatBytes(value) {
    var size = Number(value || 0);
    if (size < 1024) return size + ' B';
    if (size < 1024 * 1024) return (size / 1024).toFixed(size < 10240 ? 1 : 0).replace(/\.0$/, '') + ' KB';
    if (size < 1024 * 1024 * 1024) return (size / 1024 / 1024).toFixed(size < 10 * 1024 * 1024 ? 1 : 0).replace(/\.0$/, '') + ' MB';
    return (size / 1024 / 1024 / 1024).toFixed(2).replace(/\.00$/, '') + ' GB';
  }

  function countdown(deadline, nowMs) {
    if (!deadline) return { expired: false, text: '不限截止时间', urgent: false, soon: false };
    var diff = Date.parse(deadline) - (nowMs || Date.now());
    if (isNaN(diff)) return { expired: false, text: '截止时间待确认', urgent: false, soon: false };
    if (diff <= 0) return { expired: true, text: '已截止', urgent: false, soon: false };
    var totalMinutes = Math.floor(diff / 60000);
    var days = Math.floor(totalMinutes / 1440);
    var hours = Math.floor((totalMinutes % 1440) / 60);
    var minutes = totalMinutes % 60;
    var text;
    if (days >= 1) text = '剩余 ' + days + ' 天 ' + hours + ' 小时';
    else if (hours >= 1) text = '剩余 ' + hours + ' 小时 ' + minutes + ' 分';
    else if (totalMinutes >= 1) text = '仅剩 ' + totalMinutes + ' 分钟';
    else text = '即将截止';
    return { expired: false, text: text, urgent: totalMinutes < 60, soon: totalMinutes < 24 * 60 };
  }

  var MODES = {
    code: { key: 'code', tag: 'A', title: '每人专属码', short: '专属码', desc: '每人一个专属码，身份互不混淆，适合需要严格区分提交人的场景。' },
    class: { key: 'class', tag: 'B', title: '班级码 + 设备绑定', short: '班级码', desc: '班级码只用来验证成员身份，每台设备绑定一位同学，默认只能绑定一次。' },
    open: { key: 'open', tag: 'C', title: '直接选择姓名', short: '直接选名', desc: '最简单的方式：直接选择或填写名字。适合自愿提交、互相信任的班级；不保证姓名真实。' }
  };

  function modeInfo(mode) { return MODES[mode] || MODES.open; }

  function extLabel(name) {
    var text = String(name || '');
    var idx = text.lastIndexOf('.');
    if (idx > 0 && idx < text.length - 1) return text.slice(idx + 1, idx + 5).toUpperCase();
    return 'FILE';
  }

  function icon(name) {
    var paths = {
      shield: '<path d="M12 3l7 3v5c0 4.4-2.9 8.4-7 9.6C7.9 19.4 5 15.4 5 11V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
      lock: '<rect x="4.5" y="10" width="15" height="10" rx="2.2"/><path d="M8 10V7.5a4 4 0 018 0V10"/><circle cx="12" cy="15" r="1.2" fill="currentColor" stroke="none"/>',
      user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.5-4 3.2-6 7-6s6.5 2 7 6"/>',
      upload: '<path d="M12 16V4"/><path d="M7.5 8.5L12 4l4.5 4.5"/><path d="M4 15v3.5A1.5 1.5 0 005.5 20h13a1.5 1.5 0 001.5-1.5V15"/>',
      file: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v5h4"/>',
      clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.2 2"/>',
      check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
      trash: '<path d="M4.5 7h15"/><path d="M9 7V4h6v3"/><path d="M6.5 7l.8 13h9.4l.8-13"/><path d="M10 11v5.5M14 11v5.5"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      download: '<path d="M12 4v12"/><path d="M7.5 11.5L12 16l4.5-4.5"/><path d="M4 19.5h16"/>',
      refresh: '<path d="M20 7v5h-5"/><path d="M18.5 16a8 8 0 11.5-9.5L20 12"/>',
      arrow: '<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>',
      chevron: '<path d="M6 9l6 6 6-6"/>',
      copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M5 15V6a1 1 0 011-1h9"/>',
      settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.34 1.87l.06.06-2.8 2.8-.06-.06a1.7 1.7 0 00-1.87-.34 1.7 1.7 0 00-1.04 1.56V21H9.97v-.11a1.7 1.7 0 00-1.04-1.56 1.7 1.7 0 00-1.87.34l-.06.06-2.8-2.8.06-.06A1.7 1.7 0 004.6 15a1.7 1.7 0 00-1.56-1.04H2.93V9.97h.11A1.7 1.7 0 004.6 8.93a1.7 1.7 0 00-.34-1.87l-.06-.06 2.8-2.8.06.06a1.7 1.7 0 001.87.34 1.7 1.7 0 001.04-1.56V2.93h4.06v.11a1.7 1.7 0 001.04 1.56 1.7 1.7 0 001.87-.34l.06-.06 2.8 2.8-.06.06a1.7 1.7 0 00-.34 1.87 1.7 1.7 0 001.56 1.04h.11v4.06h-.11A1.7 1.7 0 0019.4 15z"/>',
      users: '<circle cx="9" cy="8" r="3"/><path d="M2.8 20c.4-3.6 2.7-5.7 6.2-5.7s5.8 2.1 6.2 5.7"/><path d="M16 5.5a3 3 0 010 5.8"/><path d="M18 14.6c2 .6 3.2 2.4 3.5 5.4"/>',
      list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/>',
      book: '<path d="M4 5.5A2.5 2.5 0 016.5 3H20v16H6.5A2.5 2.5 0 004 21.5z"/><path d="M4 19a2 2 0 012-2h14"/>',
      inbox: '<path d="M4 13l3-8h10l3 8v6H4z"/><path d="M4 13h5l1.5 3h3L15 13h5"/>',
      archive: '<rect x="3.5" y="4.5" width="17" height="4" rx="1"/><path d="M5 8.5V20h14V8.5"/><path d="M9.5 13h5"/>'
    };
    return '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (paths[name] || '') + '</svg>';
  }

  window.CC = {
    esc: esc, setCsrf: setCsrf, getCsrf: getCsrf, api: api, toast: toast, confirm: confirmAction, copyText: copyText,
    formatDate: formatDate, formatShortDate: formatShortDate, formatBytes: formatBytes, countdown: countdown, downloadFile: downloadFile,
    modeInfo: modeInfo, extLabel: extLabel, icon: icon
  };
})();