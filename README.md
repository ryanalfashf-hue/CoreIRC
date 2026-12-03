# 💬 CoreIRC

**A zero-dependency, IRC-style real-time web chat.**

![License](https://img.shields.io/badge/license-MIT-blue)
![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen)
![Deps](https://img.shields.io/badge/npm%20deps-0-brightgreen)

CoreIRC is a small chat server + browser client inspired by classic IRC:
channels, nicks, join/part messages, private messages, and slash commands —
with **no npm packages at all**. The WebSocket layer (RFC 6455) is
hand-rolled in [`lib/websocket.js`](lib/websocket.js).

## ✨ Features

- 🚪 **Channels** — join/part/create channels (`#general`, `#random`, …)
- 🏷️ **Nicks** — unique nicknames with live rename announcements
- 💬 **Slash commands** — `/join`, `/part`, `/nick`, `/me`, `/msg`, `/list`, `/help`, `/quit`
- 🔒 **Private messages** — IRC-style queries opened in their own view
- 🕰️ **Message history** — persisted per channel to `data/history.json`
- 🔁 **Auto-reconnect** — your channels and view are restored on reconnect
- 🌧️ **Flood protection** — crude but effective rate limiting
- 📱 **Responsive** — three-pane desktop layout collapses cleanly on mobile
- 📦 **Zero dependencies** — `npm start` and done (no `npm install`)

## 🚀 Quick Start

```bash
git clone https://github.com/ryanalfashf-hue/CoreIRC.git
cd CoreIRC
npm start
```

Open **http://localhost:3000**, pick a nick, and start chatting.
Open a second browser tab to see join/part and messaging live.

> Requires Node.js ≥ 18. There is nothing to install — zero npm dependencies.

## 🎹 Commands

| Command | Description |
|---|---|
| `/join #channel` | Join or create a channel |
| `/part [#channel]` | Leave a channel |
| `/nick newnick` | Change your nickname |
| `/me action` | Send an action (`* alice waves`) |
| `/msg nick text` | Send a private message |
| `/list` | List channels on the server |
| `/help` | Show all commands |
| `/quit` | Disconnect |

## 🏗️ Architecture

```
Browser (public/)                 Node server (server.js)
┌──────────────────┐   WebSocket  ┌─────────────────────────┐
│ index.html       │◄────────────►│ lib/websocket.js        │
│ styles.css       │  JSON msgs   │  (RFC 6455 handshake,   │
│ app.js (vanilla) │              │   frames, ping/pong)    │
└──────────────────┘              │ chat rooms, nicks,      │
                                  │ history → data/         │
                                  └─────────────────────────┘
```

### Protocol (JSON over WebSocket)

Client → server:

| Message | Payload |
|---|---|
| `hello` | `{nick, channels[]}` — register (and rejoin on reconnect) |
| `say` | `{channel, text}` — chat message or `/command` |
| `join` / `part` | `{channel}` |
| `nick` | `{nick}` |

Server → client:

| Message | Payload |
|---|---|
| `welcome` | `{nick, channels[]}` — registration OK |
| `joined` / `parted` | `{channel, topic?}` |
| `history` | `{channel, messages[]}` |
| `msg` | `{channel, kind, from, text, ts, to?}` — kinds: `msg`, `join`, `part`, `nick`, `me`, `pm` |
| `users` | `{channel, users[]}` |
| `error` / `help` / `list` / `bye` / `nick` | … |

## 📁 Project Structure

```
CoreIRC/
├── lib/
│   └── websocket.js     # hand-rolled WebSocket server (RFC 6455 subset)
├── public/
│   ├── index.html       # login + three-pane chat UI
│   ├── styles.css       # dark terminal theme, responsive
│   └── app.js           # client state, rendering, reconnect
├── scripts/
│   └── smoke-test.js    # end-to-end WS test (node scripts/smoke-test.js)
├── server.js            # HTTP static + chat logic
├── package.json         # zero dependencies
└── data/                # chat history (gitignored, created at runtime)
```

## 🧪 Testing

```bash
npm start &            # in one terminal
npm run smoke-test     # in another → prints ALL PASS
```

## 📝 License

MIT — see [LICENSE](LICENSE).
