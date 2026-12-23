'use strict';

// 网页嗅探窗口工具栏逻辑：与主进程通过 preload 暴露的 window.api 通信
const $ = (selector) => document.querySelector(selector);
const bridge = window.api;

const state = {
  open: false,
  hasPage: false,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  url: '',
  pageTitle: '',
  error: '',
  itemCount: 0,
  theme: 'dark',
};

function apply(statePatch) {
  if (!statePatch || typeof statePatch !== 'object') return;
  for (const key of Object.keys(state)) {
    if (statePatch[key] !== undefined) state[key] = statePatch[key];
  }
  render();
}

function render() {
  document.documentElement.dataset.theme = state.theme === 'light' ? 'light' : 'dark';

  $('#backBtn').disabled = !state.canGoBack;
  $('#fwdBtn').disabled = !state.canGoForward;
  $('#reloadBtn').classList.toggle('loading', Boolean(state.loading));

  const input = $('#addrInput');
  if (document.activeElement !== input) input.value = state.url || '';

  $('#welcome').classList.toggle('hidden', Boolean(state.hasPage));

  const err = $('#barError');
  if (state.error) {
    err.textContent = state.error;
    err.title = state.error;
    err.classList.remove('hidden');
  } else {
    err.classList.add('hidden');
  }

  $('#captureCount').textContent = `已捕获 ${state.itemCount} 条`;
  $('#captureBtn').classList.toggle('has-items', state.itemCount > 0);
  document.title = state.pageTitle ? `${state.pageTitle} · 网页嗅探` : '网页嗅探 · 万能抓取';
}

async function go(value) {
  const text = String(value || '').trim();
  try {
    const snapshot = await bridge.sniffNav('go', text);
    if (snapshot) apply(snapshot);
  } catch (_) { /* 嗅探窗口关闭瞬间可能失败，忽略 */ }
  $('#addrInput').blur();
}

function bind() {
  $('#backBtn').addEventListener('click', () => bridge.sniffNav('back').then(apply).catch(() => {}));
  $('#fwdBtn').addEventListener('click', () => bridge.sniffNav('forward').then(apply).catch(() => {}));
  $('#reloadBtn').addEventListener('click', () => bridge.sniffNav('reload').then(apply).catch(() => {}));
  $('#addrForm').addEventListener('submit', (event) => {
    event.preventDefault();
    go($('#addrInput').value);
  });
  $('#addrInput').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') $('#addrInput').blur();
  });
  $('#captureBtn').addEventListener('click', () => bridge.focusMainOnSniff());

  bridge.on('sniff:state', (next) => apply(next));
  bridge.on('sniff:focus-address', () => {
    const input = $('#addrInput');
    input.focus();
    input.select();
  });
}

async function init() {
  bind();
  try {
    const snapshot = await bridge.getSniffState();
    if (snapshot) apply(snapshot);
    else render();
  } catch (_) {
    render();
  }
}

init();
