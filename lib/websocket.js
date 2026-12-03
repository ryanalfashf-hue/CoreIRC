'use strict';

/**
 * Minimal zero-dependency WebSocket server (RFC 6455 subset).
 * Supports: text frames, ping/pong, close handshake, client masking.
 * Fragmented messages are not reassembled (clients rarely fragment small JSON).
 */

const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 10 * 1024 * 1024; // 10 MiB safety cap

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

class WebSocketConnection {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.onmessage = null; // (text: string) => void
    this.onclose = null; // () => void
    this._closed = false;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._finish());
    socket.on('error', () => this._finish());
  }

  _finish() {
    if (this._closed) return;
    this._closed = true;
    if (this.onclose) this.onclose();
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    // Guard against unbounded buffering of garbage data
    if (this.buffer.length > MAX_PAYLOAD + 64) {
      this.close();
      return;
    }
    while (!this._closed) {
      const frame = this._parseFrame();
      if (!frame) break;
      this._handleFrame(frame);
    }
  }

  _parseFrame() {
    const buf = this.buffer;
    if (buf.length < 2) return null;

    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;

    if (len === 126) {
      if (buf.length < 4) return null;
      len = buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (buf.length < 10) return null;
      const big = buf.readBigUInt64BE(2);
      if (big > BigInt(MAX_PAYLOAD)) {
        this.close();
        return null;
      }
      len = Number(big);
      offset = 10;
    }

    const maskOffset = offset;
    if (masked) offset += 4;
    if (buf.length < offset + len) return null;

    let payload = buf.subarray(offset, offset + len);
    if (masked) {
      const mask = buf.subarray(maskOffset, maskOffset + 4);
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    }

    this.buffer = buf.subarray(offset + len);
    return { opcode, payload };
  }

  _handleFrame({ opcode, payload }) {
    switch (opcode) {
      case 0x1: // text
        if (this.onmessage) this.onmessage(payload.toString('utf8'));
        break;
      case 0x2: // binary — ignored (chat protocol is JSON only)
        break;
      case 0x8: // close
        this.close();
        break;
      case 0x9: // ping → pong
        this._sendFrame(0xa, payload);
        break;
      case 0xa: // pong
        break;
      default: // 0x0 continuation — not supported, drop
        break;
    }
  }

  _sendFrame(opcode, payload) {
    if (this._closed || this.socket.destroyed) return;
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    let header;
    if (data.length < 126) {
      header = Buffer.from([0x80 | opcode, data.length]);
    } else if (data.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(data.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(data.length), 2);
    }
    this.socket.write(Buffer.concat([header, data]));
  }

  /** Send a UTF-8 text message. */
  send(text) {
    this._sendFrame(0x1, text);
  }

  /** Send a protocol-level ping (keepalive). */
  ping() {
    this._sendFrame(0x9, Buffer.alloc(0));
  }

  /** Close the connection (close frame + TCP teardown). */
  close() {
    if (this._closed) return;
    this._sendFrame(0x8, Buffer.alloc(0));
    this._finish();
    this.socket.end();
  }
}

/**
 * Attach a WebSocket handler to an HTTP server's `upgrade` event.
 * @param {import('http').Server} server
 * @param {(conn: WebSocketConnection, req: import('http').IncomingMessage) => void} onConnection
 */
function attachWebSocket(server, onConnection) {
  server.on('upgrade', (req, socket, head) => {
    const key = req.headers['sec-websocket-key'];
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const version = req.headers['sec-websocket-version'];

    if (!key || upgrade !== 'websocket' || version !== '13') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    socket.setNoDelay(true);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
    );
    if (head && head.length) socket.unshift(head);

    const conn = new WebSocketConnection(socket);
    onConnection(conn, req);
  });
}

module.exports = { attachWebSocket, WebSocketConnection };
