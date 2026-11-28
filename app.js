'use strict';

const API = 'https://api.github.com';
const CFG_KEY = 'filebridge.cfg.v1';
const MAX_SIZE = 50 * 1024 * 1024;
const LAZY_TEXT = 40;
const LAZY_IMG = 24;
const LONG_TEXT = 320;

const TEXT_EXTS = new Set(['txt','md','markdown','json','csv','log','xml','yml','yaml','ini','conf','config','toml','js','mjs','cjs','ts','css','html','htm','sh','bash','zsh','py','rb','go','rs','java','c','h','cpp','hpp','cs','php','sql','swift','kt','dart','lua','vim','bat','ps1','cmake','gradle','properties']);
const IMG_EXTS = new Set(['png','jpg','jpeg','gif','webp','svg','bmp','ico','avif']);
const IMG_MIME = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', svg:'image/svg+xml', bmp:'image/bmp', ico:'image/x-icon', avif:'image/avif' };
const TS_RE = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})_(.+)$/;

const cfg = { token:'', owner:'', repo:'file-bridge-data', branch:'', isPrivate:true };
let messages = [];
let outbox = [];
const queue = [];
let pumping = false;
let currentTab = 'chat';
let lastFetchAt = 0;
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
    showTab('chat');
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
  if (!confirm('清除本机的连接配置？（不影响已发送的消息）')) return;
  localStorage.removeItem(CFG_KEY);
  cfg.token = ''; cfg.owner = ''; cfg.repo = 'file-bridge-data'; cfg.branch = ''; cfg.isPrivate = true;
  el.token.value = ''; el.owner.value = ''; el.repo.value = 'file-bridge-data';
  renderConn();
  showTab('settings');
  toast('已清除');
}

/* ---------- 工具 ---------- */

function uid() { return Math.random().toString(36).slice(2); }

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

function fmtWhen(w) {
  if (!w) return '';
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const today = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  const date = w.slice(0, 10), time = w.slice(11, 16);
  return (date === today ? '今天 ' : date.slice(5) + ' ') + time;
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

function tsNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds());
}

function encPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

async function toB64(file) {
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  const parts = [];
  for (let i = 0; i < u8.length; i += 0x8000) {
    parts.push(String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + 0x8000, u8.length))));
  }
  return btoa(parts.join(''));
}

function isNearBottom() {
  return document.body.scrollHeight - window.scrollY - window.innerHeight < 300;
}

function scrollBottom() { window.scrollTo(0, document.body.scrollHeight); }

function collectFiles(dt) {
  const got = [];
  for (const item of dt.items || []) {
    if (item.kind === 'file') { const f = item.getAsFile(); if (f) got.push(f); }
  }
  if (!got.length && dt.files) for (const f of dt.files) if (f) got.push(f);
  return got;
}

function empty(msg) {
  const d = document.createElement('div');
  d.className = 'empty';
  d.textContent = msg;
  if (!ready()) {
    const b = document.createElement('button');
    b.className = 'btn primary';
    b.textContent = '去设置';
    b.dataset.goto = 'settings';
    d.appendChild(b);
  }
  return d;
}

function act(text, fn, danger) {
  const b = document.createElement('button');
  b.className = 'act' + (danger ? ' danger' : '');
  b.textContent = text;
  b.addEventListener('click', fn);
  return b;
}

/* ---------- 消息内容加载 ---------- */

const textCache = new Map();
function loadText(m) {
  let p = textCache.get(m.path);
  if (!p) {
    p = fetchRaw(m).then(r => r.text());
    textCache.set(m.path, p);
    p.catch(() => textCache.delete(m.path));
  }
  return p;
}

const imgCache = new Map();
function loadImg(m) {
  let p = imgCache.get(m.path);
  if (!p) {
    p = (async () => {
      const ext = extOf(m.label);
      let blob = await (await fetchRaw(m)).blob();
      if (IMG_MIME[ext] && blob.type !== IMG_MIME[ext]) {
        blob = new Blob([await blob.arrayBuffer()], { type: IMG_MIME[ext] });
      }
      return URL.createObjectURL(blob);
    })();
    imgCache.set(m.path, p);
    p.catch(() => imgCache.delete(m.path));
  }
  return p;
}

function fetchRaw(m) {
  return gh('/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + encPath(m.path) + '?ref=' + encodeURIComponent(cfg.branch), {
    headers: { 'Accept': 'application/vnd.github.raw' }
  });
}

/* ---------- 对话流 ---------- */

async function loadMessages() {
  if (!ready()) { messages = []; renderStream(); return; }
  lastFetchAt = Date.now();
  try {
    const data = await (await gh('/repos/' + cfg.owner + '/' + cfg.repo + '/git/trees/' + encodeURIComponent(cfg.branch) + '?recursive=1&_=' + Date.now())).json();
    messages = (data.tree || [])
      .filter(t => t.type === 'blob' && t.path.indexOf('files/') === 0)
      .map(t => {
        const name = t.path.slice(6);
        const m = TS_RE.exec(name);
        const label = m ? m[5] : name;
        const when = m ? (m[1] + ' ' + m[2] + ':' + m[3] + ':' + m[4]) : '';
        const ext = extOf(label);
        const kind = IMG_EXTS.has(ext) ? 'img' : TEXT_EXTS.has(ext) ? 'text' : 'file';
        return { path: t.path, label, when, size: t.size, sha: t.sha, kind };
      });
    messages.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  } catch (e) {
    toast('读取失败：' + friendly(e));
  }
  reconcileOutbox();
  renderStream();
}

function reconcileOutbox() {
  const paths = new Set(messages.map(m => m.path));
  outbox = outbox.filter(o => !(o.status === '完成' && o.path && paths.has(o.path)));
}

function renderStream() {
  const keepBottom = isNearBottom();
  el.stream.innerHTML = '';
  if (!ready()) {
    el.stream.appendChild(empty('还没有连接仓库，先到「设置」里完成连接'));
    return;
  }
  if (!messages.length && !outbox.length) {
    el.stream.appendChild(empty('还没有消息。发一段文字，或点 ＋ / 粘贴 / 拖拽来发送文件'));
    return;
  }
  const auto = new Set();
  let textBudget = LAZY_TEXT, imgBudget = LAZY_IMG;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind === 'text' && textBudget > 0) { auto.add(m.path); textBudget--; }
    if (m.kind === 'img' && imgBudget > 0) { auto.add(m.path); imgBudget--; }
  }
  for (const m of messages) el.stream.appendChild(renderMsg(m, auto.has(m.path)));
  for (const o of outbox) el.stream.appendChild(renderOutboxItem(o));
  if (keepBottom) scrollBottom();
}

function renderMsg(m, autoLoad) {
  const wrap = document.createElement('div');
  wrap.className = 'msg';
  const bubble = document.createElement('div');
  bubble.className = 'bubble ' + m.kind;

  if (m.kind === 'text') {
    if (m.label && m.label !== '文本.txt') {
      const cap = document.createElement('div');
      cap.className = 'msg-file-label';
      cap.textContent = m.label;
      bubble.appendChild(cap);
    }
    const box = document.createElement('div');
    box.className = 'msg-text';
    const fill = (txt) => {
      box.classList.remove('collapsed');
      if (txt.length > LONG_TEXT) {
        box.textContent = txt.slice(0, LONG_TEXT) + ' …（点击查看全文）';
        box.addEventListener('click', () => showTextModal(m, txt));
      } else {
        box.textContent = txt;
      }
      if (isNearBottom()) scrollBottom();
    };
    if (autoLoad) {
      box.textContent = '…';
      box.classList.add('collapsed');
      loadText(m).then(fill).catch(() => {
        box.textContent = '（加载失败，点击重试）';
        box.classList.add('collapsed');
        box.addEventListener('click', () => loadText(m).then(fill).catch(() => {}), { once: true });
      });
    } else {
      box.textContent = '点击查看内容';
      box.classList.add('collapsed');
      box.addEventListener('click', () => {
        box.textContent = '…';
        loadText(m).then(fill).catch(() => { box.textContent = '（加载失败，点击重试）'; });
      }, { once: true });
    }
    bubble.appendChild(box);
  } else if (m.kind === 'img') {
    const img = document.createElement('img');
    img.alt = m.label;
    img.title = '点击查看大图';
    const ph = document.createElement('div');
    ph.className = 'ph';
    const load = () => loadImg(m).then(url => {
      img.src = url;
      ph.remove();
      if (isNearBottom()) scrollBottom();
    }).catch(() => {
      ph.textContent = '（图片加载失败，点击重试）';
      ph.addEventListener('click', () => load(), { once: true });
    });
    if (autoLoad) {
      ph.textContent = '加载图片…';
      load();
    } else {
      ph.textContent = '点击查看图片';
      ph.addEventListener('click', () => { ph.textContent = '加载图片…'; load(); }, { once: true });
    }
    img.addEventListener('click', () => showImageModal(m));
    bubble.appendChild(img);
    bubble.appendChild(ph);
  } else {
    const card = document.createElement('div');
    card.className = 'filecard';
    card.title = '点击下载';
    const icon = document.createElement('div');
    icon.className = 'fileicon';
    icon.textContent = extOf(m.label).slice(0, 4).toUpperCase() || 'FILE';
    const info = document.createElement('div');
    info.className = 'fileinfo';
    const nm = document.createElement('div');
    nm.className = 'fname';
    nm.textContent = m.label;
    const sz = document.createElement('div');
    sz.className = 'fsize';
    sz.textContent = fmtSize(m.size);
    info.appendChild(nm);
    info.appendChild(sz);
    card.appendChild(icon);
    card.appendChild(info);
    card.addEventListener('click', () => downloadMsg(m));
    bubble.appendChild(card);
  }

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  const time = document.createElement('span');
  time.textContent = fmtWhen(m.when);
  meta.appendChild(time);
  if (m.kind === 'text') meta.appendChild(act('复制', () => copyMsg(m)));
  else meta.appendChild(act('下载', () => downloadMsg(m)));
  meta.appendChild(act('删除', () => deleteMsg(m), true));

  wrap.appendChild(bubble);
  wrap.appendChild(meta);
  return wrap;
}

function renderOutboxItem(o) {
  const wrap = document.createElement('div');
  wrap.className = 'msg pending';
  const bubble = document.createElement('div');
  bubble.className = 'bubble ' + o.kind;
  if (o.kind === 'text') {
    const box = document.createElement('div');
    box.className = 'msg-text';
    box.textContent = o.text;
    bubble.appendChild(box);
  } else if (o.kind === 'img' && o.localUrl) {
    const img = document.createElement('img');
    img.src = o.localUrl;
    bubble.appendChild(img);
  } else {
    const card = document.createElement('div');
    card.className = 'filecard';
    const icon = document.createElement('div');
    icon.className = 'fileicon';
    icon.textContent = extOf(o.name).slice(0, 4).toUpperCase() || 'FILE';
    const info = document.createElement('div');
    info.className = 'fileinfo';
    const nm = document.createElement('div');
    nm.className = 'fname';
    nm.textContent = o.name;
    const sz = document.createElement('div');
    sz.className = 'fsize';
    sz.textContent = fmtSize(o.size);
    info.appendChild(nm);
    info.appendChild(sz);
    card.appendChild(icon);
    card.appendChild(info);
    bubble.appendChild(card);
  }
  const line = document.createElement('div');
  line.className = 'statusline' + (o.status === '失败' ? ' err' : '');
  if (o.status === '上传中') line.textContent = '发送中…';
  else if (o.status === '完成') line.textContent = '已发送';
  else {
    line.textContent = '失败：' + (o.error || '');
    const x = document.createElement('button');
    x.className = 'act danger';
    x.style.fontSize = '12px';
    x.textContent = '移除';
    x.addEventListener('click', () => { outbox = outbox.filter(v => v !== o); renderStream(); });
    line.appendChild(x);
  }
  wrap.appendChild(bubble);
  wrap.appendChild(line);
  return wrap;
}

/* ---------- 消息操作 ---------- */

async function copyMsg(m) {
  try {
    const txt = await loadText(m);
    await copyToClipboard(txt);
    toast('已复制');
  } catch (e) {
    toast('复制失败');
  }
}

async function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return; } catch (e) {}
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('copy failed');
}

async function downloadMsg(m) {
  try {
    toast('开始下载 ' + m.label);
    const blob = await (await fetchRaw(m)).blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = m.label;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (e) {
    toast('下载失败：' + friendly(e));
  }
}

async function deleteMsg(m) {
  if (!confirm('删除这条消息？')) return;
  try {
    await gh('/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' + encPath(m.path), {
      method: 'DELETE',
      body: JSON.stringify({ message: '删除 ' + m.label, sha: m.sha, branch: cfg.branch })
    });
    toast('已删除');
    messages = messages.filter(x => x.path !== m.path);
    renderStream();
    loadMessages();
  } catch (e) {
    toast('删除失败：' + friendly(e));
  }
}

function showTextModal(m, txt) {
  openModal(m.label, () => {
    const pre = document.createElement('pre');
    pre.textContent = txt;
    return pre;
  });
}

function showImageModal(m) {
  openModal(m.label, () => {
    const img = document.createElement('img');
    loadImg(m).then(url => { img.src = url; }).catch(() => {});
    return img;
  });
}

/* ---------- 发送 ---------- */

function enqueue(item, file) {
  queue.push({ item, file });
  pump();
}

async function pump() {
  if (pumping) return;
  pumping = true;
  for (;;) {
    const job = queue.shift();
    if (!job) break;
    try {
      const rel = await uploadOne(job.file);
      job.item.status = '完成';
      job.item.path = 'files/' + rel;
    } catch (e) {
      job.item.status = '失败';
      job.item.error = friendly(e);
    }
    renderStream();
  }
  pumping = false;
  if (outbox.some(o => o.status === '完成')) loadMessages();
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
    return rel;
  } catch (e) {
    if (e.status !== 422) throw e;
    for (let i = 1; i <= 6; i++) {
      try { await doPut(rel + '_' + i); return rel + '_' + i; } catch (e2) { if (e2.status !== 422) throw e2; }
    }
    throw new Error('文件名冲突，多次重试仍失败');
  }
}

function sendTextNow() {
  const t = el.input.value;
  if (!t.trim()) { toast('内容为空'); return; }
  if (!canWrite()) { toast('发送需要 Token，请先在「设置」里连接'); return; }
  const f = new File([t], '文本.txt', { type: 'text/plain' });
  const item = { id: uid(), kind: 'text', name: f.name, size: f.size, text: t, status: '上传中' };
  outbox.push(item);
  el.input.value = '';
  autoGrow();
  renderStream();
  scrollBottom();
  enqueue(item, f);
}

function attachFiles(list) {
  const arr = [...list];
  if (!arr.length) return;
  if (!canWrite()) { toast('发送需要 Token，请先在「设置」里连接'); return; }
  for (const f of arr) {
    if (!f) continue;
    if (f.size === 0 && !f.type) continue;
    const kind = IMG_EXTS.has(extOf(f.name)) ? 'img' : 'file';
    if (f.size > MAX_SIZE) {
      outbox.push({ id: uid(), kind, name: f.name, size: f.size, status: '失败', error: '超过 50MB 上限' });
      continue;
    }
    const item = { id: uid(), kind, name: f.name, size: f.size, status: '上传中', file: f };
    if (kind === 'img') item.localUrl = URL.createObjectURL(f);
    outbox.push(item);
    enqueue(item, f);
  }
  renderStream();
  scrollBottom();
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

/* ---------- 页面切换 / 初始化 ---------- */

function autoGrow() {
  el.input.style.height = 'auto';
  el.input.style.height = Math.min(el.input.scrollHeight, 140) + 'px';
}

function showTab(name) {
  currentTab = name;
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  if (el.composer) el.composer.hidden = name !== 'chat';
  if (name === 'chat') {
    if (ready() && Date.now() - lastFetchAt > 15000) loadMessages();
    else renderStream();
  }
}

function init() {
  ['connBadge','refresh','stream','composer','attachBtn','fileInput','input','sendBtn','token','owner','repo','saveBtn','clearBtn','connInfo','toast','modal','modalTitle','modalClose','modalBody'].forEach(id => { el[id] = $('#' + id); });

  document.querySelectorAll('.tabs .tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)));
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-goto]');
    if (b) showTab(b.dataset.goto);
  });

  el.refresh.addEventListener('click', () => loadMessages());
  el.saveBtn.addEventListener('click', validate);
  el.clearBtn.addEventListener('click', clearCfg);
  el.modalClose.addEventListener('click', closeModal);
  el.modal.addEventListener('click', e => { if (e.target === el.modal) closeModal(); });

  el.attachBtn.addEventListener('click', () => el.fileInput.click());
  el.fileInput.addEventListener('change', () => { attachFiles(el.fileInput.files); el.fileInput.value = ''; });
  el.sendBtn.addEventListener('click', sendTextNow);
  el.input.addEventListener('input', autoGrow);
  el.input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) {
      e.preventDefault();
      sendTextNow();
    }
  });

  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => { e.preventDefault(); if (currentTab === 'chat') attachFiles(e.dataTransfer.files); });
  document.addEventListener('paste', e => {
    const dt = e.clipboardData;
    if (!dt) return;
    const got = collectFiles(dt);
    if (got.length) {
      e.preventDefault();
      if (currentTab === 'chat') attachFiles(got);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentTab === 'chat' && ready() && Date.now() - lastFetchAt > 20000) loadMessages();
  });

  el.token.value = cfg.token;
  el.owner.value = cfg.owner;
  el.repo.value = cfg.repo;
  renderConn();
  showTab('chat');
}

document.addEventListener('DOMContentLoaded', init);
