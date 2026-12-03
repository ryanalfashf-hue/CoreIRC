'use strict';

/**
 * Smoke test for CoreIRC — works on Node >= 18 with zero dependencies.
 * Opens a raw TCP socket, performs the WebSocket handshake (client side),
 * registers a nick, joins #general, sends a message, changes nick,
 * and verifies the server's responses.
 *
 * Usage:  npm start &  then  node scripts/smoke-test.js
 */

const net = require('net');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

/* ------------------------- minimal WS client ------------------------- */

function maskFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, 0x80 | payload.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  }
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

function parseFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let head = 2;
    if (len === 126) {
      if (buffer.length - offset < 4) break;
      len = buffer.readUInt16BE(offset + 2);
      head = 4;
    } else if (len === 127) {
      if (buffer.length - offset < 10) break;
      len = Number(buffer.readBigUInt64BE(offset + 2));
      head = 10;
    }
    const maskOff = head;
    if (masked) head += 4;
    if (buffer.length - offset < head + len) break;
    let payload = buffer.subarray(offset + head, offset + head + len);
    if (masked) {
      const mask = buffer.subarray(offset + maskOff, offset + maskOff + 4);
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    }
    frames.push({ opcode, payload });
    offset += head + len;
  }
  return { frames, rest: buffer.subarray(offset) };
}

/* ----------------------------- test flow ----------------------------- */

const socket = net.connect(PORT, HOST);
let buffer = Buffer.alloc(0);
let handshaken = false;
let phase = 'hello';

const timeout = setTimeout(() => {
  console.error(`FAIL: timed out in phase "${phase}"`);
  process.exit(1);
}, 10_000);

function fail(text) {
  console.error('FAIL:', text);
  process.exit(1);
}

function pass(text) {
  console.log('PASS:', text);
}

function send(obj) {
  socket.write(maskFrame(JSON.stringify(obj)));
}

function handleMessage(msg) {
  if (phase === 'hello' && msg.type === 'welcome') {
    if (msg.nick !== 'smoketester') fail('wrong nick in welcome');
    pass('welcome with nick');
    phase = 'joined';
    return;
  }

  if (phase === 'joined' && msg.type === 'joined') {
    if (msg.channel !== '#general') fail('did not auto-join #general');
    pass('auto-joined #general');
    phase = 'say';
    send({ type: 'say', channel: '#general', text: 'hello from smoke test' });
    return;
  }

  if (phase === 'say' && msg.type === 'msg' && msg.text === 'hello from smoke test') {
    if (msg.from !== 'smoketester' || msg.kind !== 'msg') fail('bad echo payload');
    pass('message echo received');
    phase = 'nick';
    send({ type: 'say', channel: '#general', text: '/nick smoketester2' });
    return;
  }

  if (phase === 'nick' && msg.type === 'nick') {
    if (msg.nick !== 'smoketester2') fail('nick not changed');
    pass('nick change acknowledged');
    phase = 'done';
    clearTimeout(timeout);
    console.log('ALL PASS');
    socket.end();
    process.exit(0);
  }

  if (msg.type === 'error') fail(`server error: ${msg.text}`);
}

socket.on('connect', () => {
  const key = crypto.randomBytes(16).toString('base64');
  socket.write(
    'GET / HTTP/1.1\r\n' +
      `Host: ${HOST}:${PORT}\r\n` +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Key: ${key}\r\n` +
      'Sec-WebSocket-Version: 13\r\n\r\n'
  );
});

socket.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);

  if (!handshaken) {
    const idx = buffer.indexOf('\r\n\r\n');
    if (idx === -1) return;
    const head = buffer.subarray(0, idx).toString('utf8');
    if (!head.includes('101 Switching Protocols')) fail(`bad handshake: ${head.split('\r\n')[0]}`);
    buffer = buffer.subarray(idx + 4);
    handshaken = true;
    pass('websocket handshake (101)');
    send({ type: 'hello', nick: 'smoketester' });
  }

  const { frames, rest } = parseFrames(buffer);
  buffer = rest;
  for (const f of frames) {
    if (f.opcode === 0x1) {
      let msg;
      try {
        msg = JSON.parse(f.payload.toString('utf8'));
      } catch {
        fail('non-JSON message from server');
      }
      handleMessage(msg);
    } else if (f.opcode === 0x8) {
      if (phase !== 'done') fail('server closed connection early');
    }
  }
});

socket.on('error', (err) => fail(`socket error: ${err.message} (is the server running on port ${PORT}?)`));
