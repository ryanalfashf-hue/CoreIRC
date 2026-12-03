'use strict';

/**
 * CoreIRC server — IRC-style real-time web chat.
 * - Serves the static client from /public
 * - Chat runs over a hand-rolled WebSocket (lib/websocket.js)
 * - Zero npm dependencies; history persisted to data/history.json
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { attachWebSocket } = require('./lib/websocket');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const HISTORY_LIMIT = 200; // messages kept per channel
const MAX_TEXT = 500; // max characters per message
const MAX_AUTOJOIN = 20; // channels re-joined on reconnect

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/* ----------------------------- static files ----------------------------- */

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let filePath = path.join(PUBLIC_DIR, urlPath === '/' ? 'index.html' : urlPath);

  // Prevent path traversal outside of /public
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      filePath = path.join(PUBLIC_DIR, 'index.html'); // SPA fallback
    }
    const ext = path.extname(filePath).toLowerCase();
    fs.readFile(filePath, (readErr, data) => {
      if (readErr) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(data);
    });
  });
});

/* ------------------------------ chat state ------------------------------ */

/** @type {Map<string, {topic: string, users: Set<string>, history: object[]}>} */
const channels = new Map();

function createChannel(name, topic) {
  const chan = { topic, users: new Set(), history: [] };
  channels.set(name, chan);
  return chan;
}

createChannel('#general', 'Welcome to CoreIRC — be nice and stay on topic.');
createChannel('#random', 'Off-topic: memes, pets, weather, chaos.');

// Restore persisted history (per channel, capped)
try {
  const saved = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  for (const [name, msgs] of Object.entries(saved)) {
    if (channels.has(name) && Array.isArray(msgs)) {
      channels.get(name).history = msgs.slice(-HISTORY_LIMIT);
    }
  }
} catch {
  /* first run: no history yet */
}

let saveTimer = null;
function persistHistory() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const out = {};
      for (const [name, chan] of channels) out[name] = chan.history.slice(-HISTORY_LIMIT);
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(out));
    } catch (err) {
      console.error('Failed to persist history:', err.message);
    }
  }, 1000);
}

/** @type {Set<{ws: any, nick: string|null, channels: Set<string>, stamps: number[]}>} */
const clients = new Set();

const send = (client, obj) => client.ws.send(JSON.stringify(obj));
const errorTo = (client, text) => send(client, { type: 'error', text });

function normalizeChannel(raw) {
  let name = String(raw || '').trim().toLowerCase();
  if (!name) return null;
  if (!name.startsWith('#')) name = '#' + name;
  if (!/^#[a-z0-9_-]{1,32}$/.test(name)) return null;
  return name;
}

function normalizeNick(raw) {
  return String(raw || '').trim().replace(/\s+/g, '').slice(0, 24);
}

function findClientByNick(nick) {
  const n = nick.toLowerCase();
  for (const c of clients) {
    if (c.nick && c.nick.toLowerCase() === n) return c;
  }
  return null;
}

function nickTaken(nick, except) {
  const found = findClientByNick(nick);
  return found !== null && found !== except;
}

function pushHistory(chanName, entry) {
  const chan = channels.get(chanName);
  if (!chan) return;
  chan.history.push(entry);
  if (chan.history.length > HISTORY_LIMIT) chan.history.shift();
  persistHistory();
}

function broadcastChannel(chanName, obj) {
  const chan = channels.get(chanName);
  if (!chan) return;
  for (const c of clients) {
    if (c.channels.has(chanName)) send(c, obj);
  }
}

/** Push a system/chat entry to history and broadcast it to the channel. */
function announce(chanName, kind, from, text) {
  const entry = { kind, from, text, ts: Date.now() };
  pushHistory(chanName, entry);
  broadcastChannel(chanName, { type: 'msg', channel: chanName, ...entry });
}

function broadcastUsers(chanName) {
  const chan = channels.get(chanName);
  if (!chan) return;
  const users = [...chan.users].sort((a, b) => a.localeCompare(b));
  broadcastChannel(chanName, { type: 'users', channel: chanName, users });
}

function joinChannel(client, chanName) {
  if (!chanName) return errorTo(client, 'Invalid channel name.');
  if (client.channels.has(chanName)) return errorTo(client, `Already in ${chanName}.`);
  if (!channels.has(chanName)) createChannel(chanName, 'No topic set.');
  const chan = channels.get(chanName);

  client.channels.add(chanName);
  chan.users.add(client.nick);

  send(client, { type: 'joined', channel: chanName, topic: chan.topic });
  announce(chanName, 'join', client.nick, `joined ${chanName}`);
  broadcastUsers(chanName);
  send(client, { type: 'history', channel: chanName, messages: chan.history });
  return true;
}

function leaveChannel(client, chanName, closed) {
  const chan = channels.get(chanName);
  if (!chan || !client.channels.has(chanName)) return;
  client.channels.delete(chanName);
  chan.users.delete(client.nick);
  announce(chanName, 'part', client.nick, closed ? 'connection closed' : `left ${chanName}`);
  broadcastUsers(chanName);
  if (!closed) send(client, { type: 'parted', channel: chanName });
}

function changeNick(client, rawNick) {
  const nick = normalizeNick(rawNick);
  if (!nick) return errorTo(client, 'Nick cannot be empty.');
  if (nick.toLowerCase() === client.nick.toLowerCase()) return;
  if (nickTaken(nick, client)) return errorTo(client, `Nick "${nick}" is already taken.`);

  const old = client.nick;
  client.nick = nick;
  for (const chanName of client.channels) {
    const chan = channels.get(chanName);
    chan.users.delete(old);
    chan.users.add(nick);
    announce(chanName, 'nick', old, `is now known as ${nick}`);
    broadcastUsers(chanName);
  }
  send(client, { type: 'nick', nick });
}

function sendHelp(client) {
  send(client, {
    type: 'help',
    lines: [
      '/join #channel   — join or create a channel',
      '/part [#channel] — leave a channel',
      '/nick newnick    — change your nickname',
      '/me action       — send an action (e.g. /me waves)',
      '/msg nick text   — send a private message',
      '/list            — list channels on the server',
      '/help            — show this list',
      '/quit            — disconnect',
    ],
  });
}

function handleCommand(client, chanName, text) {
  const [cmd, ...rest] = text.slice(1).split(/\s+/);
  const arg = rest.join(' ');

  switch ((cmd || '').toLowerCase()) {
    case 'help':
      return sendHelp(client);

    case 'join': {
      const target = normalizeChannel(arg);
      if (!target) return errorTo(client, 'Usage: /join #channel');
      return joinChannel(client, target);
    }

    case 'part': {
      const target = normalizeChannel(arg) || chanName;
      if (!target || !client.channels.has(target)) {
        return errorTo(client, `You are not in ${target || 'that channel'}.`);
      }
      return leaveChannel(client, target, false);
    }

    case 'nick':
      return changeNick(client, arg);

    case 'me': {
      if (!arg.trim()) return errorTo(client, 'Usage: /me action');
      if (!client.channels.has(chanName)) return errorTo(client, `You are not in ${chanName}.`);
      return announce(chanName, 'me', client.nick, arg.slice(0, MAX_TEXT));
    }

    case 'msg': {
      const sp = arg.indexOf(' ');
      if (sp < 1) return errorTo(client, 'Usage: /msg nick text');
      const to = arg.slice(0, sp);
      const body = arg.slice(sp + 1).slice(0, MAX_TEXT);
      if (!body) return errorTo(client, 'Usage: /msg nick text');
      const target = findClientByNick(to);
      if (!target) return errorTo(client, `No such nick: ${to}`);
      const entry = { kind: 'pm', from: client.nick, text: body, ts: Date.now() };
      send(target, { type: 'msg', channel: `@${client.nick}`, ...entry });
      send(client, { type: 'msg', channel: `@${target.nick}`, ...entry });
      return;
    }

    case 'list': {
      const list = [...channels.entries()].map(([name, c]) => ({
        name,
        topic: c.topic,
        count: c.users.size,
      }));
      send(client, { type: 'list', channels: list });
      return;
    }

    case 'quit':
      send(client, { type: 'bye' });
      return setTimeout(() => client.ws.close(), 50);

    default:
      return errorTo(client, `Unknown command: /${cmd} — try /help`);
  }
}

function handleSay(client, chanName, text) {
  text = String(text || '').slice(0, MAX_TEXT);
  if (!text.trim()) return;

  // crude flood protection: max 15 messages / 5 seconds
  const now = Date.now();
  client.stamps = client.stamps.filter((t) => now - t < 5000);
  if (client.stamps.length >= 15) return errorTo(client, 'Slow down — flood protection active.');
  client.stamps.push(now);

  if (text.startsWith('/')) return handleCommand(client, chanName, text);
  if (!client.channels.has(chanName)) return errorTo(client, `You are not in ${chanName}.`);
  announce(chanName, 'msg', client.nick, text);
}

function register(client, msg) {
  const nick = normalizeNick(msg.nick);
  if (!nick) return errorTo(client, 'Nick cannot be empty.');
  if (nickTaken(nick, client)) return errorTo(client, `Nick "${nick}" is already taken.`);
  client.nick = nick;

  // On (re)connect the client asks to rejoin its previous channels
  const auto = (Array.isArray(msg.channels) ? msg.channels : [])
    .map(normalizeChannel)
    .filter(Boolean)
    .slice(0, MAX_AUTOJOIN);
  const wanted = [...new Set(auto.length ? auto : ['#general'])];

  send(client, {
    type: 'welcome',
    nick,
    channels: [...channels.entries()].map(([name, c]) => ({
      name,
      topic: c.topic,
      users: [...c.users],
    })),
  });

  for (const chanName of wanted) joinChannel(client, chanName);
}

/* --------------------------- websocket handler --------------------------- */

attachWebSocket(server, (ws) => {
  const client = { ws, nick: null, channels: new Set(), stamps: [] };
  clients.add(client);

  ws.onmessage = (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (!client.nick) {
      if (msg.type === 'hello') register(client, msg);
      return;
    }

    switch (msg.type) {
      case 'say':
        handleSay(client, msg.channel, msg.text);
        break;
      case 'join':
        joinChannel(client, normalizeChannel(msg.channel));
        break;
      case 'part':
        leaveChannel(client, normalizeChannel(msg.channel), false);
        break;
      case 'nick':
        changeNick(client, msg.nick);
        break;
      case 'list':
        sendHelp(client); // (fall through safety) — real list below
        send(client, {
          type: 'list',
          channels: [...channels.entries()].map(([name, c]) => ({
            name,
            topic: c.topic,
            count: c.users.size,
          })),
        });
        break;
    }
  };

  ws.onclose = () => {
    clients.delete(client);
    for (const chanName of [...client.channels]) leaveChannel(client, chanName, true);
  };
});

// Keepalive: ping all clients every 30s (also flushes dead sockets)
setInterval(() => {
  for (const c of clients) c.ws.ping();
}, 30_000).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`CoreIRC server → http://localhost:${PORT}`);
});
