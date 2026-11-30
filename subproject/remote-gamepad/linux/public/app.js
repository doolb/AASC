'use strict';
const $ = id => document.getElementById(id);
let socket = null, imageUrl = null, streamReady = false;
const status = value => { $('status').textContent = value; };
const showError = value => { $('error').textContent = value || ''; };
async function api(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}
async function loadDisplays() {
  const data = await api('/api/displays');
  $('display-list').replaceChildren(...data.displays.map(display => { const item = document.createElement('option'); item.value = display; return item; }));
  if (!$('display').value && data.displays.length) $('display').value = data.displays[0];
}
async function loadMonitors() {
  try {
    const data = await api(`/api/monitors?display=${encodeURIComponent($('display').value.trim())}`);
    $('monitor').replaceChildren(...data.monitors.map(monitor => { const option = document.createElement('option'); option.value = monitor.name; option.textContent = `${monitor.name} · ${monitor.width}×${monitor.height}`; return option; }));
    if (!data.monitors.length) throw new Error('没有可用显示器');
    showError('');
  } catch (error) { $('monitor').replaceChildren(); showError(error.message); }
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault(); $('login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: $('token').value }) });
    $('token').value = ''; $('login-panel').hidden = true; $('session-panel').hidden = false; status('已登录');
    try { await loadDisplays(); await loadMonitors(); } catch (error) { showError(error.message); }
  } catch (error) { $('login-error').textContent = error.message; }
});
$('refresh').addEventListener('click', async () => { try { await loadDisplays(); await loadMonitors(); } catch (error) { showError(error.message); } });
$('load-monitors').addEventListener('click', loadMonitors);
$('display').addEventListener('change', loadMonitors);
$('quality').addEventListener('input', () => { $('quality-label').textContent = $('quality').value; });
function send(value) { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value)); }
function disconnect() { if (socket) { send({ type: 'release' }); socket.close(); } }
function setDisconnected(message) {
  streamReady = false; $('connect').disabled = false; $('connect').textContent = '连接桌面'; $('disconnect').disabled = true; $('fullscreen').disabled = true; $('mobile-keyboard-button').disabled = true; $('touch-keyboard').hidden = true;
  $('desktop').hidden = true; $('placeholder').hidden = false; $('detail').textContent = ''; status(message);
  if (imageUrl) { URL.revokeObjectURL(imageUrl); imageUrl = null; }
}
$('connect').addEventListener('click', () => {
  if (!$('monitor').value) return showError('请先加载并选择显示器');
  const selection = { type: 'start', display: $('display').value.trim(), monitor: $('monitor').value, encoder: $('encoder').value, quality: Number($('quality').value), fps: Number($('fps').value) };
  if (socket?.readyState === WebSocket.OPEN) { streamReady = false; showError(''); status('正在切换'); send(selection); return; }
  disconnect(); showError(''); status('正在连接'); $('connect').disabled = true;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const current = new WebSocket(`${scheme}//${location.host}/ws`); socket = current; current.binaryType = 'blob';
  current.onopen = () => current.send(JSON.stringify(selection));
  current.onmessage = event => {
    if (current !== socket) return;
    if (typeof event.data !== 'string') {
      const next = URL.createObjectURL(event.data); const previous = imageUrl; imageUrl = next;
      $('desktop').src = next; if (previous) URL.revokeObjectURL(previous);
      $('desktop').hidden = false; $('placeholder').hidden = true; $('fullscreen').disabled = false; $('mobile-keyboard-button').disabled = !streamReady; status('画面已连接'); return;
    }
    const message = JSON.parse(event.data);
    if (message.type === 'started') { $('detail').textContent = `${message.display} · ${message.monitor.name} · ${message.monitor.width}×${message.monitor.height} · ${message.encoder === 'gpu' ? 'VA-API' : 'CPU JPEG'}`; $('disconnect').disabled = false; $('connect').disabled = false; $('connect').textContent = '切换连接'; }
    if (message.type === 'input-ready') { streamReady = true; $('mobile-keyboard-button').disabled = $('desktop').hidden; }
    if (message.type === 'error') { showError(message.message); current.close(); }
  };
  current.onerror = () => { if (current === socket) showError('连接失败；请检查服务是否运行，或是否已有其他客户端连接'); };
  current.onclose = () => { if (current === socket) { socket = null; setDisconnected('已断开'); } };
});
$('disconnect').addEventListener('click', disconnect);
$('fullscreen').addEventListener('click', () => { if ($('screen').requestFullscreen) $('screen').requestFullscreen().catch(error => showError(error.message)); });
function tapKey(code, shift = false) {
  if (!streamReady) return;
  if (shift) send({ type: 'key', code: 'ShiftLeft', down: true });
  send({ type: 'key', code, down: true }); send({ type: 'key', code, down: false });
  if (shift) send({ type: 'key', code: 'ShiftLeft', down: false });
}
$('mobile-keyboard-button').addEventListener('click', () => {
  $('touch-keyboard').hidden = !$('touch-keyboard').hidden;
  if (!$('touch-keyboard').hidden) $('mobile-input').focus();
});
for (const button of document.querySelectorAll('[data-key]')) button.addEventListener('click', () => { tapKey(button.dataset.key); $('mobile-input').focus(); });
$('mobile-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === 'Backspace') { event.preventDefault(); tapKey(event.key); }
});
$('mobile-input').addEventListener('beforeinput', event => {
  if (event.inputType === 'deleteContentBackward') { event.preventDefault(); tapKey('Backspace'); }
});
$('mobile-input').addEventListener('input', event => {
  for (const char of event.target.value) {
    if (/^[a-z]$/.test(char)) tapKey(`Key${char.toUpperCase()}`);
    else if (/^[A-Z]$/.test(char)) tapKey(`Key${char}`, true);
    else if (/^[0-9]$/.test(char)) tapKey(`Digit${char}`);
    else if (char === ' ') tapKey('Space');
  }
  event.target.value = '';
});
const desktop = $('desktop');
function coordinates(event) {
  const rect = desktop.getBoundingClientRect();
  return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
}
function move(event) { if (streamReady) send({ type: 'move', ...coordinates(event) }); }
desktop.addEventListener('pointermove', move);
desktop.addEventListener('pointerdown', event => {
  if (!streamReady) return; event.preventDefault(); desktop.focus(); desktop.setPointerCapture(event.pointerId); move(event);
  const button = event.pointerType === 'touch' ? 1 : ({ 0: 1, 1: 2, 2: 3 })[event.button];
  if (button) send({ type: 'button', button, down: true });
});
desktop.addEventListener('pointerup', event => { const button = event.pointerType === 'touch' ? 1 : ({ 0: 1, 1: 2, 2: 3 })[event.button]; if (button) send({ type: 'button', button, down: false }); });
desktop.addEventListener('pointercancel', () => send({ type: 'release' }));
desktop.addEventListener('contextmenu', event => event.preventDefault());
desktop.addEventListener('wheel', event => { if (!streamReady) return; event.preventDefault(); const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY); const button = horizontal ? (event.deltaX < 0 ? 6 : 7) : (event.deltaY < 0 ? 4 : 5); send({ type: 'wheel', button }); }, { passive: false });
for (const type of ['keydown', 'keyup']) desktop.addEventListener(type, event => { if (!streamReady) return; event.preventDefault(); if (!event.repeat) send({ type: 'key', code: event.code, down: type === 'keydown' }); });
desktop.addEventListener('blur', () => send({ type: 'release' }));
window.addEventListener('blur', () => send({ type: 'release' }));
document.addEventListener('visibilitychange', () => { if (document.hidden) send({ type: 'release' }); });
