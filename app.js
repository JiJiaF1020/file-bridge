'use strict';

const API = 'https://api.github.com';
const CFG_KEY = 'filebridge.cfg.v1';
const MAX_SIZE = 50 * 1024 * 1024;
const PREVIEW_TEXT_LIMIT = 512 * 1024;
const TEXT_EXTS = new Set(['txt','md','markdown','json','csv','log','xml','yml','yaml','ini','conf','config','toml','js','mjs','cjs','ts','css','html','htm','sh','bash','zsh','py','rb','go','rs','java','c','h','cpp','hpp','cs','php','sql','swift','kt','dart','lua','vim','bat','ps1','cmake','gradle','properties']);
const IMG_EXTS = new Set(['png','jpg','jpeg','gif','webp','svg','bmp','ico','avif']);
const IMG_MIME = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', svg:'image/svg+xml', bmp:'image/bmp', ico:'image/x-icon', avif:'image/avif' };
const TS_RE = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})_(.+)$/;

const cfg = { token:'', owner:'', repo:'file-bridge-data', branch:'', isPrivate:true };
let files = [];
let queue = [];
let pumping = false;
let currentTab = 'send';
let toastTimer = null;

const $ = (s) => document.querySelector(s);
const el = {};

loadCfg();
function loadCfg() {
  try { Object.assign(cfg, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); } catch (e) {}
  if (!cfg.token) cfg.token = '';
  if (!cfg.owner) cfg.owner = '';
  if (!cfg.repo) cfg.repo = 'file-bridge-data';
}
function saveCfg() { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); }
function ready() { return !!(cfg.owner && cfg.repo && cfg.branch); }
function canWrite() { return ready() && !!cfg.token; }

async function gh(path, opts = {}) {
  const headers = Object.assign({
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  }, opts.headers || {});
  if (cfg.token) headers['Authorization'] = 'Bearer ' + cfg.token;
  let res;
  try {
    res = await fetch(API + path, Object.assign({ cache: 'no-store' }, opts, { headers }));
  } catch (e) {
    throw new Error('网络请求失败，请检查网络');
  }
  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); detail = j.message || ''; } catch (e) {}
    const err = new Error(detail ? (detail + '（HTTP ' + res.status + '）') : ('HTTP ' + res.status));
    err.status = res.status;
    throw err;
  }
  return res;
}

function friendly(e) {
  if (e && e.status === 401) return 'Token 无效或已过期';
  if (e && e.status === 403) return '没有权限（Token 未授权该仓库或权限不足），也可能是请求太频繁被限流';
  if (e && e.status === 404) return '仓库或文件不存在（检查用户名/仓库名；私有仓库需要 Token）';
  return (e && e.message) || String(e);
}

/* ---------- 设置 ---------- */

async function validate() {
  const token = el.token.value.trim();
  let owner = el.owner.value.trim();
  owner = owner.replace(/^https:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const repo = el.repo.value.trim();
  if (!owner || !repo) { toast('请填写 GitHub 用户名和仓库名'); return; }
  el.saveBtn.disabled = true;
  el.saveBtn.textContent = '验证中…';
  const backup = Object.assign({}, cfg);
  cfg.token = token; cfg.owner = owner; cfg.repo = repo;
  try {
    const info = await (await gh('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo))).json();
    cfg.branch = info.default_branch;
    cfg.isPrivate = !!info.private;
    if (cfg.isPrivate && !cfg.token) throw new Error('这是私有仓库，需要填写 Token（公开仓库可不填，仅查看）');
    saveCfg();
    renderConn();
    toast('连接成功：' + info.full_name);
    showTab(canWrite() ? 'send' : 'files');
  } catch (e) {
    Object.assign(cfg, backup);
    renderConn();
    toast('连接失败：' + friendly(e));
  } finally {
    el.saveBtn.disabled = false;
    el.saveBtn.textContent = '保存并验证';
  }
}

function renderConn() {
  if (!ready()) {
    el.connBadge.textContent = '未连接';
    el.connBadge.className = 'badge';
    el.connInfo.textContent = '';
    return;
  }
  el.connBadge.textContent = '已连接 ' + cfg.owner + '/' + cfg.repo;
  el.connBadge.className = 'badge ok';
  el.connInfo.textContent = '已连接：' + cfg.owner + '/' + cfg.repo +
    ' · 分支 ' + cfg.branch + ' · ' + (cfg.isPrivate ? '私有仓库' : '公开仓库') +
    (canWrite() ? ' · 可发送' : ' · 只读');
}

function clearCfg() {
  if (!confirm('清除本机的连接配置？（不影响已上传的文件）')) return;
  localStorage.removeItem(CFG_KEY);
  cfg.token = ''; cfg.owner = ''; cfg.repo = 'file-bridge-data'; cfg.branch = ''; cfg.isPrivate = true;
  el.token.value = ''; el.owner.value = ''; el.repo.value = 'file-bridge-data';
  renderConn();
  showTab('settings');
  toast('已清除');
}

/* ---------- 上传 ---------- */

function addFiles(list) {
  const arr = [...list];
  if (!arr.length) return;
  if (!canWrite()) { toast('发送需要 Token，请先在「设置」里连接'); return; }
  for (const f of arr) {
    if (!f) continue;
    if (f.size === 0 && !f.type) continue;
    if (f.size > MAX_SIZE) {
      queue.push({ name: f.name, status: '失败', error: '超过 50MB 上限' });
      continue;
    }
    queue.push({ file: f, name: f.name, status: '等待' });
  }
  renderQueue();
  pump();
}

async function pump() {
  if (pumping) return;
  pumping = true;
  let uploaded = 0;
  for (;;) {
    const item = queue.find(q => q.status === '等待');
    if (!item) break;
    item.status = '上传中';
    renderQueue();
    try {
      await uploadOne(item.file);
      item.status = '完成';
      uploaded++;
    } catch (e) {
      item.status = '失败';
      item.error = friendly(e);
    }
    renderQueue();
  }
  pumping = false;
  if (uploaded) loadFiles();
}

async function uploadOne(file) {
  const base = sanitize(file.name) || '未命名';
  const rel = tsNow() + '_' + base;
  const content = await toB64(file);
  const doPut = (p) => gh('/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + encPath('files/' + p), {
    method: 'PUT',
    body: JSON.stringify({ message: '上传 ' + base, branch: cfg.branch, content })
  });
  try {
    await doPut(rel);
  } catch (e) {
    if (e.status !== 422) throw e;
    for (let i = 1; i <= 6; i++) {
      try { await doPut(rel + '_' + i); return; } catch (e2) { if (e2.status !== 422) throw e2; }
    }
    throw new Error('文件名冲突，多次重试仍失败');
  }
}

function renderQueue() {
  el.queue.innerHTML = '';
  el.queueBar.hidden = queue.length === 0;
  for (const q of queue) {
    const d = document.createElement('div');
    d.className = 'item';
    const top = document.createElement('div');
    top.className = 'item-top';
    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = q.name;
    const meta = document.createElement('span');
    meta.className = 'item-meta' + (q.status === '完成' ? ' done' : q.status === '失败' ? ' fail' : '');
    meta.textContent = q.status + (q.error ? '：' + q.error : '');
    top.appendChild(name); top.appendChild(meta);
    d.appendChild(top);
    el.queue.appendChild(d);
  }
}

function clearQueue() {
  if (pumping) { toast('还有文件在上传，稍等'); return; }
  queue = [];
  renderQueue();
}

function sanitize(name) {
  return name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
}

async function toB64(file) {
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  const parts = [];
  for (let i = 0; i < u8.length; i += 0x8000) {
    parts.push(String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + 0x8000, u8.length))));
  }
  return btoa(parts.join(''));
}

function tsNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds());
}

function encPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

/* ---------- 文件列表 ---------- */

async function loadFiles() {
  if (!ready()) { files = []; renderFiles(); return; }
  el.refresh.disabled = true;
  try {
    const data = await (await gh('/repos/' + cfg.owner + '/' + cfg.repo + '/git/trees/' + encodeURIComponent(cfg.branch) + '?recursive=1&_=' + Date.now())).json();
    files = (data.tree || [])
      .filter(t => t.type === 'blob' && t.path.indexOf('files/') === 0)
      .map(t => ({ path: t.path, name: t.path.slice(6), size: t.size, sha: t.sha }));
    files.sort((a, b) => (a.path < b.path ? 1 : a.path > b.path ? -1 : 0));
  } catch (e) {
    toast('读取失败：' + friendly(e));
  } finally {
    el.refresh.disabled = false;
    renderFiles();
  }
}

function parseName(name) {
  const m = TS_RE.exec(name);
  if (!m) return { when: '', label: name };
  return { when: m[1] + ' ' + m[2] + ':' + m[3] + ':' + m[4], label: m[5] };
}

function extOf(name) {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

function previewable(f) {
  const ext = extOf(f.name);
  return IMG_EXTS.has(ext) || (TEXT_EXTS.has(ext) && (f.size || 0) <= PREVIEW_TEXT_LIMIT);
}

function renderFiles() {
  el.fileList.innerHTML = '';
  if (!ready()) { el.fileList.appendChild(empty('请先在「设置」里连接仓库')); return; }
  if (!files.length) { el.fileList.appendChild(empty('还没有文件，去「发送」页传一个')); return; }
  for (const f of files) {
    const { when, label } = parseName(f.name);
    const row = document.createElement('div');
    row.className = 'item';

    const top = document.createElement('div');
    top.className = 'item-top';
    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = label;
    name.title = f.name;
    const meta = document.createElement('span');
    meta.className = 'item-meta';
    meta.textContent = (when ? when + ' · ' : '') + fmtSize(f.size);
    top.appendChild(name); top.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'item-actions';
    if (previewable(f)) {
      const pv = btn('预览');
      pv.addEventListener('click', () => previewFile(f));
      actions.appendChild(pv);
    }
    const dl = btn('下载');
    dl.addEventListener('click', () => downloadFile(f));
    actions.appendChild(dl);
    if (cfg.token) {
      const del = btn('删除');
      del.className = 'btn danger-ghost';
      del.addEventListener('click', () => deleteFile(f));
      actions.appendChild(del);
    }

    row.appendChild(top);
    row.appendChild(actions);
    el.fileList.appendChild(row);
  }
}

function btn(text) {
  const b = document.createElement('button');
  b.className = 'btn';
  b.textContent = text;
  return b;
}

function empty(msg) {
  const d = document.createElement('div');
  d.className = 'empty';
  d.textContent = msg;
  return d;
}

async function fetchRaw(f) {
  return gh('/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + encPath(f.path) + '?ref=' + encodeURIComponent(cfg.branch), {
    headers: { 'Accept': 'application/vnd.github.raw' }
  });
}

async function downloadFile(f) {
  try {
    toast('开始下载 ' + f.name);
    const blob = await (await fetchRaw(f)).blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (e) {
    toast('下载失败：' + friendly(e));
  }
}

async function previewFile(f) {
  try {
    const ext = extOf(f.name);
    if (IMG_EXTS.has(ext)) {
      let blob = await (await fetchRaw(f)).blob();
      if (IMG_MIME[ext] && blob.type !== IMG_MIME[ext]) {
        blob = new Blob([await blob.arrayBuffer()], { type: IMG_MIME[ext] });
      }
      const url = URL.createObjectURL(blob);
      openModal(f.name, () => {
        const img = document.createElement('img');
        img.src = url;
        return img;
      }, () => URL.revokeObjectURL(url));
    } else {
      const txt = await (await fetchRaw(f)).text();
      openModal(f.name, () => {
        const pre = document.createElement('pre');
        pre.textContent = txt.slice(0, 200000);
        return pre;
      });
    }
  } catch (e) {
    toast('预览失败：' + friendly(e));
  }
}

async function deleteFile(f) {
  if (!confirm('删除 ' + f.name + '？')) return;
  try {
    await gh('/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + encPath(f.path), {
      method: 'DELETE',
      body: JSON.stringify({ message: '删除 ' + f.name, sha: f.sha, branch: cfg.branch })
    });
    toast('已删除');
    files = files.filter(x => x.path !== f.path);
    renderFiles();
    loadFiles();
  } catch (e) {
    toast('删除失败：' + friendly(e));
  }
}

/* ---------- 弹窗 / 提示 ---------- */

function openModal(title, build, onCleanup) {
  el.modalTitle.textContent = title;
  el.modalBody.innerHTML = '';
  el.modalBody.appendChild(build());
  el.modal._cleanup = onCleanup || null;
  el.modal.hidden = false;
}

function closeModal() {
  el.modal.hidden = true;
  el.modalBody.innerHTML = '';
  if (el.modal._cleanup) { el.modal._cleanup(); el.modal._cleanup = null; }
}

function toast(msg) {
  el.toast.textContent = msg;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, 3500);
}

/* ---------- 页面切换 ---------- */

function showTab(name) {
  currentTab = name;
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  updateSendGate();
  if (name === 'files') loadFiles();
}

function updateSendGate() {
  const w = canWrite();
  el.sendGate.hidden = w;
  el.sendArea.hidden = !w;
  if (!w) {
    el.gateMsg.textContent = ready()
      ? '当前是只读模式（公开仓库），发送文件需要在「设置」里填写 Token。'
      : '第一次使用请先在「设置」里连接你的数据仓库。';
  }
}

/* ---------- 初始化 ---------- */

function init() {
  ['connBadge','gateMsg','sendGate','sendArea','drop','fileInput','noteText','sendNote','queueBar','queueClear','queue','fileList','refresh','token','owner','repo','saveBtn','clearBtn','connInfo','toast','modal','modalTitle','modalClose','modalBody'].forEach(id => { el[id] = $('#' + id); });

  document.querySelectorAll('#tabs .tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)));
  document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.goto)));

  el.saveBtn.addEventListener('click', validate);
  el.clearBtn.addEventListener('click', clearCfg);
  el.refresh.addEventListener('click', loadFiles);
  el.queueClear.addEventListener('click', clearQueue);
  el.modalClose.addEventListener('click', closeModal);
  el.modal.addEventListener('click', e => { if (e.target === el.modal) closeModal(); });

  const drop = el.drop;
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
  drop.addEventListener('click', () => el.fileInput.click());
  el.fileInput.addEventListener('change', () => { addFiles(el.fileInput.files); el.fileInput.value = ''; });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());

  document.addEventListener('paste', e => {
    if (currentTab !== 'send') return;
    const t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return;
    const dt = e.clipboardData;
    if (!dt) return;
    const got = [];
    for (const item of dt.items || []) {
      if (item.kind === 'file') { const f = item.getAsFile(); if (f) got.push(f); }
    }
    if (!got.length && dt.files && dt.files.length) for (const f of dt.files) got.push(f);
    if (got.length) { e.preventDefault(); addFiles(got); }
  });

  el.sendNote.addEventListener('click', () => {
    const t = el.noteText.value;
    if (!t.trim()) { toast('内容为空'); return; }
    const f = new File([t], '文本.txt', { type: 'text/plain' });
    addFiles([f]);
    el.noteText.value = '';
  });

  el.token.value = cfg.token;
  el.owner.value = cfg.owner;
  el.repo.value = cfg.repo;
  renderConn();
  showTab(ready() ? (canWrite() ? 'send' : 'files') : 'settings');
}

document.addEventListener('DOMContentLoaded', init);
