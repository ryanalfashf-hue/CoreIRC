'use strict';

/**
 * CoreIRC client — vanilla JS, no frameworks.
 * Talks JSON over WebSocket to server.js.
 */

const el = (id) => document.getElementById(id);

const state = {
  ws: null,
  nick: null,
  registered: false,
  closing: false, // intentional disconnect (/quit)
  current: null, // '#channel' or '@nick'
  views: new Map(), // key -> { topic, messages: [], unread: number }
  users: new Map(), // '#channel' -> string[]
  serverChannels: [], // from welcome: [{name, topic}]
};

/* ------------------------------- helpers ------------------------------- */

function send(obj) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(obj));
  }
}

const PALETTE = ['#f87171', '#fb923c', '#facc15', '#4ade80', '#22d3ee', '#60a5fa', '#c084fc', '#f472b6'];

function nickColor(nick) {
  let h = 0;
  for (const ch of nick) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function viewOf(key) {
  if (!state.views.has(key)) {
    state.views.set(key, {
      topic: key.startsWith('#') ? 'No topic set.' : 'Private query',
      messages: [],
      unread: 0,
    });
  }
  return state.views.get(key);
}

function switchTo(key) {
  if (!state.views.has(key)) return;
  state.current = key;
  state.views.get(key).unread = 0;
  renderAll();
  const input = el('say-input');
  input.focus();
}

function pushSys(text, isError) {
  if (!state.current) return;
  const v = viewOf(state.current);
  v.messages.push({
    kind: isError ? 'error' : 'sys',
    text,
    ts: Date.now(),
  });
  if (state.current && !isError) renderMessages(true);
  else if (isError) renderMessages(true);
}

/* ------------------------------ rendering ------------------------------ */

function renderAll() {
  renderChannels();
  renderHeader();
  renderMessages(true);
  renderUsers();
}

function renderChannels() {
  const list = el('channel-list');
  list.innerHTML = '';

  const chanKeys = [...state.views.keys()].filter((k) => k.startsWith('#'));
  const queryKeys = [...state.views.keys()].filter((k) => k.startsWith('@'));

  for (const key of chanKeys) list.appendChild(channelItem(key));

  if (queryKeys.length) {
    const label = document.createElement('li');
    label.className = 'section-label';
    label.textContent = 'private';
    list.appendChild(label);
    for (const key of queryKeys) list.appendChild(channelItem(key));
  }

  if (!chanKeys.length && !queryKeys.length) {
    const li = document.createElement('li');
    li.className = 'empty-side';
    li.textContent = 'No channels yet';
    list.appendChild(li);
  }
}

function channelItem(key) {
  const li = document.createElement('li');
  li.className = 'channel' + (state.current === key ? ' active' : '');

  const name = document.createElement('span');
  name.textContent = key;
  li.appendChild(name);

  const v = state.views.get(key);
  if (v && v.unread > 0) {
    const badge = document.createElement('b');
    badge.className = 'badge';
    badge.textContent = v.unread > 99 ? '99+' : String(v.unread);
    li.appendChild(badge);
  }

  li.addEventListener('click', () => switchTo(key));
  return li;
}

function renderHeader() {
  const key = state.current;
  const v = key ? state.views.get(key) : null;
  el('chan-name').textContent = key || '—';
  el('chan-topic').textContent = v ? v.topic : 'Join a channel to start chatting';
  const input = el('say-input');
  input.placeholder = key ? `Message ${key}  ·  /help for commands` : 'Join a channel first (/join #name)';
  input.disabled = !key;
}

function renderMessages(force) {
  const box = el('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  box.innerHTML = '';

  const key = state.current;
  const v = key ? state.views.get(key) : null;
  if (!v) {
    const empty = document.createElement('div');
    empty.className = 'line kind-sys';
    empty.innerHTML = '<span class="time"></span><span class="sys-text">Welcome to CoreIRC — join a channel from the left, or try /join #random</span>';
    box.appendChild(empty);
    return;
  }

  for (const m of v.messages) box.appendChild(renderEntry(m));

  if (force || nearBottom) box.scrollTop = box.scrollHeight;
}

function renderEntry(m) {
  const div = document.createElement('div');
  div.className = 'line kind-' + (m.kind || 'msg');

  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = m.ts ? fmtTime(m.ts) : '';
  div.appendChild(time);

  const kind = m.kind || 'msg';

  if (kind === 'join' || kind === 'part' || kind === 'nick' || kind === 'me' || kind === 'sys' || kind === 'error') {
    if (kind !== 'sys' && kind !== 'error') {
      const mark = document.createElement('span');
      mark.className = 'sys-mark';
      mark.textContent = kind === 'me' ? '*' : '•';
      div.appendChild(mark);

      const who = document.createElement('span');
      who.className = 'nick';
      who.style.color = nickColor(m.from || '');
      who.textContent = ' ' + (m.from || '');
      div.appendChild(who);
    }

    const rest = document.createElement('span');
    rest.className = 'sys-text';
    rest.textContent = ' ' + (m.text || '');
    div.appendChild(rest);
    if (kind === 'error') div.classList.add('error');
  } else if (kind === 'pm') {
    const tag = document.createElement('span');
    tag.className = 'pm-tag';
    tag.textContent = m.from === state.nick ? `PM → ${m.to}` : `PM ← ${m.from}`;

    const body = document.createElement('span');
    body.className = 'pm-text';
    body.textContent = ' ' + (m.text || '');

    div.append(tag, body);
  } else {
    const who = document.createElement('span');
    who.className = 'nick';
    who.style.color = nickColor(m.from || '');
    who.textContent = m.from || '?';
    div.appendChild(who);

    const body = document.createElement('span');
    body.textContent = ' ' + (m.text || '');
    div.appendChild(body);
  }

  return div;
}

function renderUsers() {
  const list = el('user-list');
  list.innerHTML = '';
  const key = state.current;

  let users = [];
  if (key && key.startsWith('#')) {
    users = state.users.get(key) || [];
  } else if (key && key.startsWith('@')) {
    users = [state.nick, key.slice(1)].filter(Boolean);
  }

  el('user-count').textContent = users.length ? `(${users.length})` : '';

  for (const nick of users) {
    const li = document.createElement('li');
    if (nick === state.nick) li.className = 'me';
    li.textContent = nick;
    list.appendChild(li);
  }
}

function fillDatalist() {
  const dl = el('channel-suggestions');
  dl.innerHTML = '';
  for (const c of state.serverChannels) {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.label = c.topic || '';
    dl.appendChild(opt);
  }
}

/* ---------------------------- server events ---------------------------- */

function handle(msg) {
  switch (msg.type) {
    case 'welcome':
      state.nick = msg.nick;
      state.registered = true;
      state.serverChannels = msg.channels || [];
      el('my-nick').textContent = msg.nick;
      fillDatalist();
      hideLogin();
      break;

    case 'error':
      if (!state.registered) {
        el('login-error').textContent = msg.text;
      } else {
        pushSys(msg.text, true);
      }
      break;

    case 'joined': {
      const v = viewOf(msg.channel);
      v.topic = msg.topic || v.topic;
      switchTo(msg.channel);
      break;
    }

    case 'parted':
      state.views.delete(msg.channel);
      state.users.delete(msg.channel);
      if (state.current === msg.channel) {
        const first = [...state.views.keys()].find((k) => k.startsWith('#'));
        if (first) switchTo(first);
        else {
          state.current = null;
          renderAll();
        }
      } else {
        renderChannels();
      }
      break;

    case 'history': {
      const v = viewOf(msg.channel);
      v.messages = msg.messages || [];
      if (state.current === msg.channel) renderMessages(true);
      break;
    }

    case 'users':
      state.users.set(msg.channel, msg.users || []);
      if (state.current === msg.channel) renderUsers();
      break;

    case 'msg':
      onMessage(msg);
      break;

    case 'nick':
      state.nick = msg.nick;
      el('my-nick').textContent = msg.nick;
      break;

    case 'help':
      (msg.lines || []).forEach((line) => pushSys(line));
      break;

    case 'list': {
      const lines = (msg.channels || []).map((c) => `${c.name} (${c.count}) — ${c.topic}`);
      pushSys(lines.length ? 'Channels on server:\n' + lines.join('\n') : 'No channels on server.');
      break;
    }

    case 'bye':
      teardown('Disconnected.');
      break;
  }
}

function onMessage(msg) {
  if (!msg.channel) return;
  const isNew = !state.views.has(msg.channel);
  const v = viewOf(msg.channel);
  v.messages.push(msg);
  if (v.messages.length > 500) v.messages.shift();

  if (state.current === msg.channel) {
    renderMessages(false);
  } else {
    v.unread++;
    renderChannels();
  }

  // Auto-open brand-new private queries (IRC-style)
  if (isNew && msg.kind === 'pm') switchTo(msg.channel);
}

/* ------------------------------ connection ----------------------------- */

function connect() {
  state.closing = false;
  state.registered = false;

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}`);
  state.ws = ws;

  ws.onopen = () => {
    const auto = [...state.views.keys()].filter((k) => k.startsWith('#'));
    send({ type: 'hello', nick: state.nick, channels: auto });
  };

  ws.onmessage = (e) => {
    try {
      handle(JSON.parse(e.data));
    } catch (err) {
      console.error('bad message from server:', err);
    }
  };

  ws.onclose = () => {
    if (state.closing) return;
    state.registered = false;
    showLogin('Connection lost — click Connect to rejoin.');
  };
}

function teardown(reason) {
  state.closing = true;
  try {
    state.ws && state.ws.close();
  } catch { /* ignore */ }
  state.registered = false;
  state.nick = null;
  state.current = null;
  state.views.clear();
  state.users.clear();
  showLogin(reason || 'Disconnected.');
}

function showLogin(message) {
  el('login').classList.remove('hidden');
  el('app').classList.add('hidden');
  el('login-error').textContent = message || '';
  const nickInput = el('nick-input');
  if (state.nick) nickInput.value = state.nick;
  nickInput.focus();
  nickInput.select();
}

function hideLogin() {
  el('login').classList.add('hidden');
  el('app').classList.remove('hidden');
  if (!state.current) {
    const first = [...state.views.keys()].find((k) => k.startsWith('#'));
    if (first) state.current = first;
  }
  renderAll();
}

/* -------------------------------- input -------------------------------- */

el('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const nick = el('nick-input').value.trim();
  if (!nick) return;
  state.nick = nick;
  el('login-error').textContent = '';
  connect();
});

el('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = el('join-input');
  const raw = input.value.trim();
  if (!raw) return;
  send({ type: 'join', channel: raw });
  input.value = '';
});

// Own message history with ↑/↓
const inputHistory = [];
let histIdx = -1;

el('say-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = el('say-input');
  const text = input.value;
  if (!text.trim() || !state.current) return;

  send({ type: 'say', channel: state.current, text });
  inputHistory.push(text);
  if (inputHistory.length > 100) inputHistory.shift();
  histIdx = inputHistory.length;
  input.value = '';
});

el('say-input').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' && histIdx > 0) {
    e.preventDefault();
    histIdx--;
    e.target.value = inputHistory[histIdx];
  } else if (e.key === 'ArrowDown' && histIdx < inputHistory.length - 1) {
    e.preventDefault();
    histIdx++;
    e.target.value = inputHistory[histIdx];
  } else if (e.key === 'ArrowDown' && histIdx === inputHistory.length - 1) {
    e.preventDefault();
    histIdx = inputHistory.length;
    e.target.value = '';
  }
});
