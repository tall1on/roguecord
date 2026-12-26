<div align="center">
   <a href="https://github.com/tall1on/roguecord"><img src="client/public/roguecord.svg" alt="RogueCord" height="122px" style="height: 122px;"/></a><br>
</div>

<p align="center">RogueCord is a self-hosted, real-time communication platform where communities can run their own standalone server instances</p>

<div align="center">

[![GitHub release (latest by date)](https://img.shields.io/github/v/release/tall1on/roguecord)](https://github.com/tall1on/roguecord/releases)
[![Build Server](https://img.shields.io/github/actions/workflow/status/tall1on/roguecord/server-build.yml?branch=main&label=build%20server)](https://github.com/tall1on/roguecord/actions/workflows/server-build.yml)
[![Build Tauri Client](https://img.shields.io/github/actions/workflow/status/tall1on/roguecord/tauri-client-build.yml?branch=main&label=build%20client)](https://github.com/tall1on/roguecord/actions/workflows/tauri-client-build.yml)
[![License](https://img.shields.io/github/license/tall1on/roguecord)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Vue.js](https://img.shields.io/badge/Vue.js-3-4FC08D?logo=vuedotjs&logoColor=white)](https://vuejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![GitHub issues](https://img.shields.io/github/issues/tall1on/roguecord)](https://github.com/tall1on/roguecord/issues)
[![GitHub last commit](https://img.shields.io/github/last-commit/tall1on/roguecord)](https://github.com/tall1on/roguecord/commits/main)

</div>

This repository contains both the web client and the Node.js backend. The current implementation focuses on real-time text and voice communication using WebSocket signaling, Mediasoup-based media transport, and SQLite-backed persistence.

![RogueCord Preview](assets/preview.png)

## Quick Start

### Testing

- Test site available at: https://rc.exatek.de/
- Test server WebSocket endpoint: wss://rc1.exatek.de:1337
- Latest client and server builds available: https://github.com/tall1on/roguecord/releases


### Client

1. Download latest client build from releases: https://github.com/tall1on/roguecord/releases
2. Install for your operating system and run

### Server

<img src="assets/runs_best_on_linux.png" alt="RogueCord" style="width: 200px;"/>

1. Download latest server build from releases: https://github.com/tall1on/roguecord/releases
2. Unpack and open terminal inside the server folder
3. Install dependencies
```bash
npm ci
```
4. Setup environment variables

| Linux / Mac | Windows (PowerShell) |
|-------------|----------------------|
| <pre><code class="language-bash">cp .env.example .env && nano .env</code></pre> | <pre><code class="language-powershell">copy .env.example .env && notepad .env</code></pre> |
5. Run server
```bash
npm run start
```
6. Make sure to save your single-use admin key from console output to set up your server later
7. Connect to your server using the client (default: YOUR_SERVER_IP:1337)

All your data will be stored in the `SERVER_FOLDER/data` folder by default. Make sure to back up this folder regularly.

## Sponsors

<div align="center">

[![Sponsors](assets/panel.jpg)](https://plutoz.de)

</div>

## Current Feature Status

This section reflects the current state of the codebase. Items marked **✅ Implemented** are functional today; items marked **🚧 Partial / In-progress** are only partially wired or rely on external infrastructure. Every entry below was verified against the server message handlers, the database schema, and the client stores.

### ✅ Implemented

| Feature | Description |
|---------|-------------|
| Passwordless authentication | Challenge/response login over WebSocket using SPKI public-key signatures (`crypto.verify`, SHA-256). Identity is a key pair; the first login auto-creates the account. |
| Realtime messaging | Live send/receive over WebSocket with per-channel history loading. |
| Message formatting | Markdown like Discord (bold, italic, underline, strikethrough, headings, lists, quotes, spoilers, masked links that show their real target, code blocks with syntax colours), up to 4000 characters, written in a multi-line field with Ctrl+B/I/U, drag and drop of files, and completion of `@`, `#` and `:emoji:`. |
| Mentions | `@member`, `@role`, `@everyone`, `@here` and `#channel`, stored by id. The server decides who is mentioned (`mention_everyone` for everyone, here and roles that are not open to all) and counts unread mentions per channel, shown as red numbers. |
| Replies | Messages can reply to an earlier message in the same channel; reply context (author + attachments) is included in the broadcast. |
| Message reactions | Toggle emoji reactions, also with custom emoji, with aggregated reaction summaries (Twemoji picker on the client). |
| Custom emoji &amp; stickers | Per server: up to 200 emoji (PNG, JPG, WebP, GIF; large pictures are scaled down in the client, animations are kept) for messages, reactions, the picker and `:name:` completion, and up to 100 stickers that are sent as a message of their own. Renaming or deleting one never breaks old messages. Members with `manage_expressions` manage them. |
| Soundboard | Up to 100 sounds per server (MP3, OGG, WAV, WebM; cut after 5 seconds) that members with `use_soundboard` play for everybody in a voice channel, with rate limits, and an own volume and mute for each listener. |
| Editing, deleting &amp; pinning | Authors edit (also with arrow-up in the empty input) and delete their own messages. With `manage_messages`: delete messages of others, one by one, as a selection, or the last ones / all of one member in a channel, and pin up to 50 messages per channel. |
| Search &amp; history | Full-text search (SQLite FTS5) over all channels a member can read, with filters for member, channel, date, links, files and images. Search results, pins and replies jump to the message, and the history loads in both directions from there. |
| Polls | A question with 2 to 10 answers in a text channel (right `create_polls`): one or several choices, one hour to two weeks or without an end, optionally anonymous or with the results hidden until one has voted or until the end. Results are live, and are posted when the poll ends. |
| Events | Planned meetings in a voice channel or anywhere else, single or repeating in the time zone of their creator, with picture, reminder and a list of who is interested. Those are told when an event starts, also while another server is open. Events can be shared in chat and saved as calendar file (`.ics`). Rights: `create_events`, `manage_events`. |
| Typing indicator | Shows who is writing in the open channel. |
| File attachments | Chunked uploads (begin/chunk/complete/abort) plus inline base64 attachments on messages, with size limits; stored locally or in S3. |
| Link &amp; media embeds | Outgoing messages are enriched with link previews (title, description, author, image/video media). |
| Channels &amp; categories | Create/edit/delete/reorder channels and categories (name, topic, feed URL, category), slowmode per channel (5 seconds to 6 hours, `bypass_slowmode` exempts), with a default category + channel bootstrapped on first run. Channel types include text, voice, folder, and RSS. |
| Read / unread tracking | Per-user channel read state with mark-as-read up to a given message. |
| Threads | Side conversations of a text channel, started from a message or without one. They have the rights of their channel, count as unread and notify only for those who follow them, and are archived after a time without messages (1 hour to 1 week). `create_threads` and `send_messages_in_threads` decide who starts and writes in them, `manage_threads` who renames, archives, locks and deletes those of others. |
| Forum channels | A list of posts, each with a title, first message, files and tags and its own conversation: as a list or as cards, sorted by activity or age, filtered by tags and title, with pinned posts, guidelines and tags that can be required. |
| Voice channels | Mediasoup SFU lifecycle: join/leave, transport create/connect, produce/consume, mute/deafen, and voice-state synchronization. Router codecs in priority order: Opus audio; AV1 > H265 (when the installed mediasoup worker supports it) > H264 (Constrained Baseline/Baseline/Main/High profiles) > VP9 > VP8 video (current mediasoup 3.34.1 removed H265 in 3.16.6, so H265 is skipped automatically with a startup warning). |
| Voice moderation &amp; rooms | User limit, Opus bitrate (8–384 kbit/s, also for running microphones) and a scrypt-hashed password per voice channel; server mute/deafen that survive reconnects, move (menu or drag and drop) and disconnect; an optional AFK channel; temporary channels that members create and that disappear when empty. All of it is enforced by the server, with permissions per channel. |
| Whispering &amp; priority speaker | Hold a key or button to whisper to chosen members or whole channels, across channels; the server routes the sound only to them, and listeners see who whispers and can block it. Priority speakers lower everybody else while they hold their key. |
| Screen sharing | `getDisplayMedia` screen capture with screen-share audio as a separate track, selectable FPS (15/30/60), adaptive bitrate, and a join notification sound. |
| Camera sharing | `getUserMedia` webcam capture in regular voice channels and Drive Together as an independent track that can run alongside screen sharing, with orientation preview/rotation and remote display (full tile or picture-in-picture). Regular voice cameras negotiate the best available quality by default and expose a right-click quality menu with all typical presets (Source, 4K, 1440p, 1080p, 720p, 480p, 360p; 15/24/30/60 FPS) and adaptive producer bitrate. Camera rotation/scaling runs in a dedicated Web Worker (OffscreenCanvas + WebCodecs track streams) so frames keep flowing while the tab is in the background. Regular voice cameras at 0° publish the native camera track directly (quality presets are applied with track constraints), preserving original SDR color/range metadata on HDR displays; the worker transforms also forward unscaled/unrotated frames natively. |
| Presence &amp; profiles | Presence status plus custom status emoji and status text; editable usernames. |
| User avatars | PNG/JPG/GIF avatar upload (≤10 MB), stored locally or in S3 and served via a local route or pre-signed URL; legacy data-URL avatars are backfilled on boot. |
| Server identity &amp; settings | Single server per instance with editable title, icon (≤2 MB), rules channel, and welcome channel; a welcome message is posted on first join. |
| Moderation | Kick and ban by identity (public key) and/or IP, permanently or for a time, with a searchable ban list; timeouts from one minute to 28 days that leave only reading; optional message-history purge, ban-rule matching at authentication, and offline kicks applied on the target's next reconnect. Members can report members and messages to the moderators, and an audit log (kept for 90 days) shows who did what. |
| AutoMod &amp; raid protection | Rules for words and phrases (wildcards, tricks like look-alike letters, an allow list, names too), spam and links, each with exempt roles and channels. They block a message and give the text back, alert a channel, or time out the member. Joining can be paused by hand or by itself when many people join at once. |
| Nicknames | A name per server that is shown everywhere instead of the account name, set by the member or by moderators. |
| New members | An own welcome message and a welcome window with recommended channels, rules that new members accept before they can write or talk, and questions whose answers give roles. Members change their answers later under "Roles &amp; Channels". |
| Roles &amp; permissions | Custom server roles with color and position-based hierarchy, granular permissions across Administration / Moderation / Channels &amp; messages / Voice, allow/deny overrides per category and channel for roles and single members (enforced by the server for lists, history, live events, uploads, files and voice), built-in `admin` and `all_users` roles, role create/edit/delete/reorder, and member role assignment with hierarchy enforcement (shared client/server logic). Includes a permission editor with private channels and category sync, a view of the server as chosen roles, and an explanation of why a member can or cannot do something. |
| Folder channels | File-storage channels with list/upload/download/delete and extension + size restrictions; local or S3 storage. |
| RSS channels | Background polling of RSS/Atom feeds with content-fingerprint de-duplication; new items are posted as an RSS bot user. |
| S3-compatible storage | Optional per-server object storage (generic S3 incl. Hetzner &amp; OVH, plus Cloudflare R2) using pre-signed URLs, validation on save, and background migration of existing files. |
| Static / media serving | HTTP endpoints stream server icons, avatars, folder/attachment files, and emoji SVGs with HTTP range support; S3 objects are proxied or pre-signed. |
| Admin bootstrap | A single-use admin key is printed on first start (only when no admin exists) to claim the first admin account. |
| Invites, join modes &amp; privilege keys | A server is open to everyone with the address, asks new members for a password, or needs an invite link (with expiry, number of uses and roles). Privilege keys give a role to an existing member. |
| Notifications, keybinds &amp; appearance | Notification level and mute per server and channel (synced), desktop notifications, configurable keys (also outside the window in the desktop app during a call), a quick switcher (Ctrl+K), light/dark theme, accent colour, compact view and text size. |
| Webhooks | Addresses per text channel that take what Discord webhooks take (also the forms of Slack and GitHub), so GitHub, Grafana, Uptime Kuma or CI scripts only need another address. Messages can have cards with fields and pictures, which the server loads itself, so that readers stay unknown to others. See [docs/bots.md](docs/bots.md). |
| Bots &amp; slash commands | Accounts for programs with a token and roles, always marked as BOT. They read and write like members and add commands such as `/roll` with checked options, answered to everybody or only to the member who asked. Protocol and example: [docs/bots.md](docs/bots.md). |
| AI assistants (MCP) | Assistants that speak the Model Context Protocol, such as Claude, connect to `/api/mcp` with the token of a bot. They read, search and write messages, react and start threads, within the roles of that bot. An admin can also open public channels for reading without a token. See [docs/bots.md](docs/bots.md). |
| Server tags | A server can have a tag of up to four letters and an emoji. Members wear the tag of one of their servers next to their name, also on other servers. A click shows that server (name, icon, description, members online, address) with a button to join it. The rules for new members still count, but an admin can let people in through the tag. Nothing is asked of the other server before the click. Admins can hide tags of other servers. |
| Several servers at once | Unread messages, mentions and notifications of all saved servers, and calls that go on while another server is open. |
| Private messages | End-to-end encrypted messages and groups between devices, relayed by the servers people share: replies, reactions, edits, deleting for everybody, formatting, encrypted drafts, safety numbers and blocking. Files of any kind (25 MB unless an admin changes it) are encrypted on the device and wait on the server for up to 30 days, with a quota per member. |
| Private calls | Calls between two people with microphone, camera and screen, relayed by a server both use. The media is encrypted from device to device with keys the server never has; browsers that cannot do that cannot call. Servers that existed before an update relay files and calls only after an admin turns that on. |
| Connection keep-alive | WebSocket ping/pong heartbeat that terminates stale connections. |

### 🚧 Partial / In-progress

| Area | Current state |
|------|---------------|
| Built-in TLS | The server speaks plain HTTP/WS; secure `wss://` for production is expected to come from a TLS-terminating reverse proxy in front of it, not from the server itself. |

## Architecture

RogueCord runs as a single, self-contained server instance per community. The client and server communicate primarily over a **WebSocket JSON message protocol** — almost every app action (authentication, channels, messages, reactions, uploads, roles, moderation, voice signaling, and storage settings) is a message type dispatched in [`handleMessage()`](server/src/ws/handlers.ts). The same listener also serves binary assets (server icons, avatars, attachments, folder files, and emoji SVGs) over HTTP with range-request support.

Real-time voice and screen sharing run through a **Mediasoup SFU** ([`mediasoup.ts`](server/src/mediasoup.ts:1)), and all persistent state lives in a **self-migrating SQLite database** ([`db.ts`](server/src/db.ts:1)).

```mermaid
flowchart LR
    A[Desktop / Web Client] -- "WebSocket (JSON protocol)" --> B[RogueCord Server]
    A -- "WebRTC media (SFU)" --> C[Mediasoup Worker]
    B --- C
    B -- "HTTP (icons / avatars / files)" --> A
    B --> D[(SQLite)]
    B -. "optional" .-> E[(S3-compatible storage)]
```

For a deeper component-level breakdown, see [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Tech Stack

| Layer | Technologies |
|-------|--------------|
| **Desktop client** | Tauri 2 (Rust shell); bundles for Linux (deb/rpm/AppImage), Windows (NSIS), and macOS (app/dmg) |
| **Client UI** | Vue 3 (`<script setup>` Composition API), Vue Router 5, Pinia 4, Tailwind CSS 4, `lucide-vue-next` icons, Twemoji (a font for all text, `twemoji` for pictures, `vue3-twemoji-picker-final`) |
| **Client build** | Vite 8, TypeScript 7 (tsgo via `typescript-native-bridge`), `vue-tsc`, `mediasoup-client` |
| **Server** | Node.js + TypeScript (run via `tsx`), `ws`, Mediasoup (SFU), SQLite (Prisma Client and Prisma Migrate), `dotenv` |
| **Object storage** | AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) for S3-compatible backends with pre-signed URLs |
| **Realtime** | JSON message protocol over WebSocket + WebRTC media (SFU via Mediasoup) |

## Repository Structure

```text
roguecord/
├─ client/                      # Vue 3 + Vite + TypeScript frontend, packaged as a Tauri desktop app
│  ├─ src/
│  │  ├─ components/            # Chat, sidebars, dialogs, settings pages, voice
│  │  ├─ features/              # Hooks each feature into the app (menus, listeners)
│  │  ├─ layouts/              # App shell / main layout
│  │  ├─ stores/               # Pinia stores (chat, webrtc, ...)
│  │  ├─ utils/                # Shared helpers (e.g. serverPermissions.ts)
│  │  └─ views/
│  ├─ public/svg/              # Twemoji SVG assets
│  ├─ tauri/                   # Tauri 2 desktop shell (Rust: Cargo.toml, tauri.conf.json, capabilities/)
│  └─ package.json
├─ server/                      # Node.js + TypeScript backend (run via ts-node)
│  ├─ src/
│  │  ├─ index.ts              # HTTP + WebSocket bootstrap and static/media file serving
│  │  ├─ db.ts                 # SQLite connection + self-migrating schema bootstrap
│  │  ├─ models/               # Data access + domain queries
│  │  ├─ ws/                   # Connection manager, message dispatcher, one handler file per feature
│  │  ├─ messages/             # Message link/media embeds
│  │  ├─ storage/              # S3 and user-avatar storage backends
│  │  ├─ permissions.ts        # Roles/permissions logic, shared with the client
│  │  ├─ access.ts             # What each member may do in each channel
│  │  ├─ mediasoup.ts          # Mediasoup worker/router/transport logic
│  │  ├─ rssPolling.ts         # RSS/Atom polling service
│  │  ├─ rssDedup.ts           # RSS de-duplication helpers
│  │  ├─ uploads.ts            # Chunked upload buffering
│  │  └─ admin.ts              # Single-use admin bootstrap key
│  ├─ data/                    # SQLite DB + local files/icons/avatars (created at runtime)
│  ├─ .env.example
│  └─ package.json
├─ scripts/                     # Tooling (bump-version.mjs for release version bumps)
├─ .github/workflows/           # CI: server-build.yml, tauri-client-build.yml, release.yml
├─ package.json                 # Root tooling (version:bump script)
├─ ARCHITECTURE.md
├─ CONTRIBUTING.md
├─ AGENTS.md
└─ README.md
```

## Prerequisites

- **Node.js** 24 LTS and **npm**. The server uses built-in `node:sqlite` during database upgrades.
- **Linux recommended for the server** — Mediasoup ships native worker binaries; Linux is the primary deployment target.
- **Rust toolchain + Tauri 2 prerequisites** — required only to build/run the desktop client from source (see the [Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/)). Running the client in the browser via Vite needs only Node/npm.

## Building from Source

The [Quick Start](#quick-start) above uses the prebuilt releases. To run from source instead (for development or custom builds), start the client and server in separate terminals.

### 1) Server

```bash
cd server
npm install
copy .env.example .env
npm run start
```

> Installing server dependencies generates Prisma Client. `npm start` runs `tsx src/index.ts` without a separate build step. It prints the single-use admin key on first launch.

### 2) Client

For browser-based development against a running server:

```bash
cd client
npm install
npm run dev      # Vite dev server on http://localhost:1420
```

To run or build the Tauri desktop app:

```bash
npm run tauri:dev     # launch the desktop shell in dev mode
npm run tauri:build   # produce platform installers/bundles
```

Client scripts are defined in `client/package.json`:

| Script | Action |
|--------|--------|
| `dev` | Vite dev server (port `1420`) |
| `build` | Type-check (`vue-tsc`) + production build to `dist/` |
| `preview` | Preview the built client |
| `tauri:dev` | Run the Tauri desktop app in development |
| `tauri:build` | Build desktop bundles (deb/rpm/AppImage, NSIS, app/dmg) |

> The desktop release version is bumped from the repo root with `npm run version:bump -- <version>`; see [Releases and auto-updates](#releases-and-auto-updates).

## Releases and auto-updates

Release builds of the desktop client update themselves from GitHub Releases. The auto-updater applies to the Windows NSIS release builds published by `.github/workflows/release.yml`; non-Windows CI artifacts from `tauri-client-build.yml` are not part of the auto-update feed. On start and then every six hours they check `https://github.com/tall1on/roguecord/releases/latest/download/latest.json`, download the signed NSIS installer when a newer version is published, wait until the app is neither in use, uploading nor in a call, install it in quiet mode, and relaunch. Check results and failures are appended to `%LOCALAPPDATA%\com.roguecord.client\logs\updater.log` (under the app log directory), so problems are visible even though release builds have no console.

Debug builds skip update checks unless `ROGUECORD_UPDATE_CHECK` is set (for example `ROGUECORD_UPDATE_CHECK=1`). `ROGUECORD_UPDATE_INTERVAL_SECS` overrides the check interval in seconds. The updater endpoint and public key live in `client/tauri/tauri.conf.json` (and `client/tauri/tauri.conf.cachyos.json`); the public key matches Clubify's updater keypair.

The release workflow (`.github/workflows/release.yml`) runs on a self-hosted Windows x64 runner (`self-hosted`, `Windows`, `X64` labels) whenever `package.json`, `client/package.json`, `client/tauri/tauri.conf.json`, `client/tauri/tauri.conf.cachyos.json`, `client/tauri/Cargo.toml`, `client/tauri/Cargo.lock`, or `.github/workflows/release.yml` changes on `main`. It detects whether the version in `client/package.json` changed compared with the commit before the push (manual `workflow_dispatch` runs always build), validates that the versions in `client/tauri/tauri.conf.json`, `package.json`, `client/package.json`, `client/tauri/tauri.conf.cachyos.json`, `client/tauri/Cargo.toml`, and the `roguecord-client` package in `client/tauri/Cargo.lock` are strict SemVer and match each other, builds the NSIS installer and signed updater artifacts with `tauri-apps/tauri-action`, and uploads them to a **draft** GitHub release. The release is published only after the `*-setup.exe` installer, its `.sig` file, and `latest.json` have all uploaded. A failed build therefore never becomes "latest", so installed copies keep seeing the last complete release instead of a 404.

To sign releases, add `TAURI_SIGNING_PRIVATE_KEY` as a repository secret in the Roguecord repo settings containing the private key that matches the public key in `tauri.conf.json` (that is, copy the value of Clubify's existing secret), plus `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` only if the key has a password. The updater keypair is kept in `client/tauri/keys/` (gitignored); copy the private key without printing it using `(Get-Content "client/tauri/keys/clubify.key" -Raw).Trim() | Set-Clipboard`. GitHub Releases must be publicly readable because the updater does not ship a GitHub token. `npm run tauri:build` in `client/` still produces unsigned local bundles; signed updater artifacts are created only by the release workflow.

Bump every desktop manifest at once from the repo root, then push:

```powershell
npm run version:bump -- 0.2.0
git add package.json client/package.json client/package-lock.json client/tauri/tauri.conf.json client/tauri/tauri.conf.cachyos.json client/tauri/Cargo.toml client/tauri/Cargo.lock
git commit -m "release 0.2.0"
git push origin main
```

`npm run version:bump -- <version>` (`scripts/bump-version.mjs`) updates the root `package.json`, `client/package.json`, `client/package-lock.json`, `client/tauri/tauri.conf.json`, `client/tauri/tauri.conf.cachyos.json`, `client/tauri/Cargo.toml`, and `client/tauri/Cargo.lock` (Cargo package `roguecord-client`). The server in `server/` keeps its own independent version.

The workflow sets up Node.js 24 via `actions/setup-node`; the self-hosted runner needs the `self-hosted`, `Windows`, and `X64` labels, Rust, and the Visual Studio C++ build tools with the Windows SDK. This pipeline builds the Windows NSIS installer and updater artifacts; `tauri-client-build.yml` continues to build CI artifacts for Windows, Linux, CachyOS, and macOS, and `server-build.yml` builds the server archive.

## Environment Variables (Server)

All variables are optional and have safe code defaults. The defaults below are the values the server falls back to when the variable is unset (read in [`index.ts`](server/src/index.ts:20) and [`mediasoup.ts`](server/src/mediasoup.ts:13)); the *example* values shipped in `server/.env.example` are noted where they differ.

**Network / bind**

| Variable | Description | Default (example) |
|----------|-------------|-------------------|
| `LISTEN_IP` | HTTP/WebSocket bind IP. | `0.0.0.0` (example uses `127.0.0.1`) |
| `PORT` | HTTP/WebSocket port. | `1337` |
| `MEDIASOUP_LISTEN_IP` | Mediasoup bind IP for WebRTC traffic (`0.0.0.0` for external access). | `0.0.0.0` |
| `MEDIASOUP_ANNOUNCED_IP` | Public IP/host that clients use to reach Mediasoup. | `127.0.0.1` |
| `MEDIASOUP_LOG_LEVEL` | Mediasoup worker log level: `debug`, `warn`, `error`, or `none`. `debug` prints detailed ICE/DTLS/RTP logs. | `debug` |

**Sign-in protection** (read in [`authKeys.ts`](server/src/authKeys.ts))

| Variable | Description | Default |
|----------|-------------|---------|
| `ROGUECORD_PUBLIC_HOSTS` | Comma-separated addresses people use to reach this server, e.g. `chat.example.com,203.0.113.7` (ports are ignored; localhost always works). When set, sign-ins through any other address are refused. | empty (every address) |
| `ROGUECORD_ALLOW_LEGACY_LOGIN` | `1` also accepts sign-ins from app versions that do not name the server they sign in to. A hostile server can pass those on and act as that user here. | off |

Sign-ins are signed for one server id and the address the app connected to. **Release the updated app before updating servers:** the updated app still works with older servers, but an updated server refuses older apps with "Update Roguecord to sign in to this server." If people cannot update in time, set `ROGUECORD_ALLOW_LEGACY_LOGIN=1` for the transition.

The app remembers at which address it saw a server id and asks before signing in to the same id elsewhere. It cannot warn before it has seen the real server once; `ROGUECORD_PUBLIC_HOSTS` closes that gap.

**Reverse proxy** (read in [`clientAddress.ts`](server/src/clientAddress.ts))

| Variable | Description | Default |
|----------|-------------|---------|
| `TRUSTED_PROXIES` | Comma-separated IPs or CIDR ranges of your reverse proxy. Connections from them use the last `X-Forwarded-For` address for IP bans. Without it, everyone behind the proxy shares one address, so an IP ban locks everybody out. Never list addresses clients can connect from directly. | empty (Docker Compose trusts private ranges, because only its nginx can reach the server) |

**Media / WebRTC bitrate** (all parsed as positive integers; invalid values log a warning and fall back to the default)

| Variable | Description | Default |
|----------|-------------|---------|
| `MEDIA_VIDEO_START_BITRATE_KBPS` | Initial (start) video bitrate hint, kbps. | `6000` |
| `MEDIA_VIDEO_MAX_BITRATE_VP8_KBPS` | Max VP8 video bitrate, kbps. | `50000` |
| `MEDIA_VIDEO_MAX_BITRATE_H264_KBPS` | Max H.264 video bitrate, kbps. | `50000` |
| `MEDIA_VIDEO_MAX_BITRATE_VP9_KBPS` | Max VP9 video bitrate, kbps. | `50000` |
| `MEDIA_VIDEO_MAX_BITRATE_AV1_KBPS` | Max AV1 video bitrate, kbps. | `50000` |
| `MEDIA_VIDEO_MAX_BITRATE_H265_KBPS` | Max H265 video bitrate, kbps (used only if the installed mediasoup worker supports H265). | `50000` |
| `MEDIA_WEBRTC_MAX_INCOMING_BITRATE_BPS` | Max incoming WebRTC transport bitrate, bps. | `100000000` |
| `MEDIA_WEBRTC_INITIAL_OUTGOING_BITRATE_BPS` | Initial outgoing WebRTC transport bitrate, bps. | `100000000` |

**TURN / Coturn (UDP only)** (read in [`turn.ts`](server/src/turn.ts:1) when media transports are created)

| Variable | Description | Default |
|----------|-------------|---------|
| `TURN_URLS` | Comma-separated UDP-only TURN URLs, e.g. `turn:turn.example.com:3478?transport=udp`. When empty and `MEDIASOUP_ANNOUNCED_IP` is a public host/IP, defaults to `turn:<MEDIASOUP_ANNOUNCED_IP>:3478?transport=udp`. Set `off` to disable TURN. Only `turn:` URLs with UDP transport are accepted; `turns:` and `transport=tcp` entries are ignored (no TCP fallback). | derived from `MEDIASOUP_ANNOUNCED_IP` |
| `TURN_USERNAME` | TURN long-term credential username; must match `user=` in Coturn's config. | `roguecord` |
| `TURN_PASSWORD` | TURN long-term credential password; must match `user=` in Coturn's config. | `change-me` |
| `TURN_ICE_TRANSPORT_POLICY` | `relay` forces all media through Coturn; `all` prefers direct UDP and uses Coturn's UDP relay as fallback. | `relay` when `TURN_URLS` is set, otherwise `all` |

**RSS** (read in [`rssPolling.ts`](server/src/rssPolling.ts:227); not present in `.env.example`)

| Variable | Description | Default |
|----------|-------------|---------|
| `RSS_POLL_INTERVAL_MS` | RSS/Atom feed polling interval, ms. Values below `15000` are rejected and fall back to the default. | `120000` |

> **Note:** `server/.env.example` also lists `S3_DEFAULT_ENDPOINT`, `S3_DEFAULT_REGION`, `S3_DEFAULT_BUCKET`, and `S3_DEFAULT_PREFIX`. These are **documentation placeholders only** and are **not** read by any code — S3 settings are configured per server in the UI and stored in SQLite (see [S3-Compatible Object Storage](#s3-compatible-object-storage)).

## Networking & Ports

| Purpose | Port(s) | Notes |
|---------|---------|-------|
| HTTP + WebSocket | `PORT` (default `1337`, TCP) | Client signaling and static/media serving on a single listener. |
| Mediasoup WebRTC | `10000–10100` (UDP only) | Voice and screen-sharing media. TCP fallback is disabled. |
| Coturn TURN listener | `3478` (UDP) | UDP-only TURN endpoint when Coturn relay is enabled. |
| Coturn relay range | `49152–65535` (UDP) | Matches `min-port`/`max-port` in `coturn/turnserver.conf`. |

- WebRTC media is **UDP-only**: mediasoup opens UDP listeners only in `10000–10100` and advertises UDP candidates only. There is no TCP media fallback. Port `10080` stays unused, because browsers block it.
- Set `MEDIASOUP_ANNOUNCED_IP` to the **public IP/hostname** clients use to reach the server; behind NAT this must be your public address, not `127.0.0.1`. When Coturn relay is enabled, Coturn must also be able to reach this address on `10000–10100/udp`.
- WebRTC media can be relayed through Coturn over UDP. With a public `MEDIASOUP_ANNOUNCED_IP`, the default TURN URL is derived automatically as `turn:<MEDIASOUP_ANNOUNCED_IP>:3478?transport=udp`; see [TURN Relay (Coturn, UDP only)](#turn-relay-coturn-udp-only). TURN over TCP/TLS is not offered.
- The server speaks plain **HTTP/WS**. For production, terminate TLS with a reverse proxy (e.g. Caddy, nginx, or Traefik) in front of it so clients can connect over `https://` / `wss://` — this is how the hosted test endpoint is served.

## TURN Relay (Coturn, UDP only)

RogueCord can relay all WebRTC media through a Coturn TURN server over UDP. Only UDP is supported end-to-end: mediasoup has no TCP listener or TCP candidates, Coturn is configured without TCP/TLS listeners or TCP relay, and the server only hands UDP `turn:` URLs to clients. There is no TCP fallback.

### 1. Coturn configuration (copy-paste fast start)

The ready-to-use example lives in [`coturn/turnserver.conf`](coturn/turnserver.conf:1). Edit it if needed and copy it into place:

```bash
sudo cp coturn/turnserver.conf /etc/turnserver.conf
```

> On distributions that read `/etc/coturn/turnserver.conf`, copy it there instead.

```ini
listening-port=3478
min-port=49152
max-port=65535

# UDP-only: no TCP/TLS listeners, no TCP relay.
no-tcp
no-tls
no-tcp-relay

# Must match TURN_USERNAME / TURN_PASSWORD in server/.env.
lt-cred-mech
realm=roguecord
user=roguecord:change-me

fingerprint
stale-nonce=600
no-multicast-peers

# Uncomment and set when Coturn is behind NAT:
# external-ip=YOUR_PUBLIC_IP
```

Change the username and password in production. If your server has a 1:1 NAT public IP, set `external-ip` (for example `external-ip=203.0.113.10` or `external-ip=203.0.113.10/10.0.0.5`).

Enable and restart Coturn:

```bash
# Debian/Ubuntu: make sure the service is enabled
sudo sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
sudo systemctl enable --now coturn
sudo systemctl restart coturn
```

Open only the UDP ports you need:

```bash
sudo ufw allow 3478/udp
sudo ufw allow 49152:65535/udp
sudo ufw allow 10000:10100/udp
```

- `3478/udp`: TURN listener for clients.
- `49152–65535/udp`: Coturn relay allocations (`min-port`..`max-port`). If you narrow this range in `turnserver.conf`, open the same range.
- `10000–10100/udp`: mediasoup UDP media range; Coturn must be able to reach the RogueCord server on this range.
- Do not open Coturn TCP/TLS ports; those listeners are disabled.

### 2. Server configuration

In `server/.env`:

```ini
MEDIASOUP_ANNOUNCED_IP=YOUR_SERVER_PUBLIC_IP
# Optional: TURN_URLS defaults to turn:<MEDIASOUP_ANNOUNCED_IP>:3478?transport=udp
# TURN_URLS=turn:YOUR_TURN_HOST:3478?transport=udp
# TURN_URLS=off  # disable TURN (direct UDP only)
TURN_USERNAME=roguecord
TURN_PASSWORD=change-me
TURN_ICE_TRANSPORT_POLICY=relay
```

- `TURN_URLS` accepts a comma-separated list of `turn:` URLs. Only UDP transport is allowed; `turns:` and `transport=tcp` entries are ignored.
- When `TURN_URLS` is empty and `MEDIASOUP_ANNOUNCED_IP` is a public host/IP, the default URL is `turn:<MEDIASOUP_ANNOUNCED_IP>:3478?transport=udp`. If Coturn runs on the same public host on port `3478`, no URL config is needed. Set `TURN_URLS` explicitly when Coturn is on another host/port, or `TURN_URLS=off` to disable TURN. Loopback announced addresses (`127.0.0.1`, `localhost`) do not auto-enable TURN.
- `TURN_USERNAME` and `TURN_PASSWORD` default to `roguecord` / `change-me`, matching `coturn/turnserver.conf`. Change both together in production.
- `TURN_ICE_TRANSPORT_POLICY=relay` (the default when `TURN_URLS` is set) forces all media through Coturn. With only the derived default URL, the policy is `all`, so calls also work without Coturn. Set it to `all` to prefer direct UDP and fall back to Coturn's UDP relay.
- `MEDIASOUP_ANNOUNCED_IP` must be reachable from the Coturn host (and from clients when the policy is `all`).
- Restart the server. On startup it logs `TURN relay enabled (UDP only, policy=relay): ...` when TURN is active.

Media path with relay policy: client → `YOUR_TURN_HOST:3478/udp` → Coturn relay port (`49152–65535/udp`) → mediasoup (`MEDIASOUP_ANNOUNCED_IP:10000–10100/udp`).

**NAT / co-located Coturn (important for home routers and cloud NAT):** keep `MEDIASOUP_ANNOUNCED_IP` set to the public hostname/IP and set `external-ip=PUBLIC_IP/PRIVATE_IP` in `turnserver.conf` (for example `external-ip=203.0.113.10/192.168.3.10`). Coturn automatically rewrites peer addresses between the public mapping and the LAN address: browser-permitted public peer addresses are translated to the private IP before Coturn sends relayed traffic, and private source addresses are translated back to the public address when delivered to the browser. Do not advertise the server's LAN IP as the mediasoup candidate — that breaks Coturn's address matching and causes every ICE check to time out (`responsesReceived: 0`). `MEDIASOUP_RELAY_ANNOUNCED_IP` is ignored and logs a warning if present.

### 3. Debug logs and room analytics

Detailed WebRTC logging is enabled by default:

- **Server console** (`npm run dev` / Docker logs): every line is prefixed with `[WebRTC][server][...]` or `[TURN][server]`. It logs the resolved TURN config (without credentials), mediasoup transport creation and candidates, ICE/DTLS state changes, selected ICE tuples, `transport.connect()` results/errors, producer/consumer creation, score/layer changes and client stats reports. Mediasoup worker logs are also at `debug` level (`MEDIASOUP_LOG_LEVEL=debug`).
- **Client browser console**: every line is prefixed with `[WebRTC][client][...]`. Look for `building mediasoup-client transport options` (ICE servers, policy and candidates), `icecandidateerror` (TURN auth/reachability failures), `connectionstatechange`, `selected pair`, `produce`/`consume` events, remote track mute/unmute and speaking detector changes. Credentials are never logged.
- **Coturn**: `sudo journalctl -u coturn -f` (uncomment `verbose` in `turnserver.conf` for more detail). Check for TURN Allocate requests and 401/403 auth failures.

If clients cannot connect through TURN, the usual causes are: `MEDIASOUP_ANNOUNCED_IP` is not reachable from the Coturn host, Coturn is behind NAT without `external-ip`, UDP `3478` or `49152–65535` is blocked, the TURN hostname resolves to a proxy instead of the server, or `TURN_USERNAME`/`TURN_PASSWORD` do not match `user=` in `turnserver.conf`.

**Room analytics:** while connected to voice, open the Voice Connection popover (click the voice panel in the channel sidebar) and press **Full Room Analytics**. The popup polls all connected participants and shows participant usernames with anonymized IP addresses, relay/direct status, server ICE/DTLS states and selected tuples, mediasoup producer/consumer stats, client-reported ICE candidate pairs, RTT, bitrates, packet loss, jitter, codecs, and audio/video stream details. IP addresses are masked server-side (`203.0.x.x`, `2001:db8:xxxx:xxxx:xxxx:xxxx`) before being sent to clients.

## Docker (server only)

The repo ships a multi-stage [`Dockerfile`](Dockerfile:1) that builds a server-only image (Node.js + the mediasoup native worker + the emoji SVG assets the server serves) and an example [`docker-compose.yml`](docker-compose.yml:1).

### Build & run locally

```bash
docker build -t roguecord-server .
sudo mkdir -p /srv/roguecord/data && sudo chown 1000:1000 /srv/roguecord/data
docker run --rm -p 1337:1337 -p 10000-10100:10000-10100/udp \
  -e MEDIASOUP_ANNOUNCED_IP=<your-public-ip> \
  -v /srv/roguecord/data:/app/server/data roguecord-server
```

### With Docker Compose

1. Edit [`docker-compose.yml`](docker-compose.yml:1) and set `MEDIASOUP_ANNOUNCED_IP` to your server's public IP or domain name.
2. `docker compose up -d --build`

The SQLite database and uploaded files are persisted on the host at `/srv/roguecord/data` (mounted at `/app/server/data`). The container runs as the non-root `node` user (uid 1000), so create the directory and hand it over before the first start:

```bash
sudo mkdir -p /srv/roguecord/data && sudo chown 1000:1000 /srv/roguecord/data
```

The HTTP/WS port (`1337`) and the WebRTC media range (`10000–10100`, UDP only) are published; open the WebRTC range in your firewall. To relay media through Coturn, set `TURN_URLS`, `TURN_USERNAME`, and `TURN_PASSWORD` in the same `.env` file (they are passed through to the server container).

### Prebuilt image (CI)

The [`docker-publish`](.github/workflows/docker-publish.yml:1) workflow builds and pushes the image to **Docker Hub** **only when a new release is published** (the release workflow calls it), or via manual dispatch. Each release produces:

```
<dockerhub-username>/roguecord-server:<tag>   # e.g. v1.2.3
<dockerhub-username>/roguecord-server:latest
```

#### One-time setup (Docker Hub credentials)

The workflow authenticates to Docker Hub with two **repository secrets** (no PAT needed in the workflow itself beyond these):

1. Create an access token at **hub.docker.com → Account Settings → Security → New Access Token** (scope: *Read & Write*).
2. In the GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `DOCKERHUB_USERNAME` — your Docker Hub account name (owner of the `roguecord-server` repo).
   - `DOCKERHUB_TOKEN` — the access token from step 1.

To use the prebuilt image in Compose, comment out the `build:` block and uncomment the `image:` line in [`docker-compose.yml`](docker-compose.yml:1) (replace `<dockerhub-username>`).

## Data Storage and Migrations

- All server state is persisted in SQLite at `server/data/roguecord.db` (the `data/` directory is created automatically on first run).
- Tables include `servers`, `users`, `server_roles`, `user_server_roles`, `categories`, `channels`, `messages`, `message_attachments`, `message_reactions`, `expressions`, `message_stickers`, `channel_read_states`, `folder_channel_files`, `rss_channel_items`, `moderation_actions`, and `ban_rules`.
- Locally stored binaries live under `server/data/` in `files/`, `server-icons/`, and `user-avatars/`.
- **Migrations are automatic.** Stop the previous server before upgrading. Keep `server/data/roguecord.db` in place and allow disk space for a backup and table rebuilds. On first startup with a pre-Prisma database, the server writes `roguecord.db.pre-prisma-<timestamp>.bak` alongside it, upgrades the tables in a transaction, and records the baseline. Protect the backup like the original database.
- Startup runs `prisma migrate deploy` before accepting connections. New installations use the same [versioned migrations](server/prisma/migrations) as upgrades. For schema changes, edit [schema.prisma](server/prisma/schema.prisma) and create a **new** migration against a disposable SQLite `DATABASE_URL`. Do not edit the baseline or run `migrate dev` on a live server.

## S3-Compatible Object Storage

File storage (folder-channel files, message attachments, user avatars, and server icons) can optionally be offloaded to an S3-compatible object store. Two backends exist:

| Backend | Behavior |
|---------|----------|
| `data_dir` *(default)* | Files are stored locally under `server/data/` (`files/`, `user-avatars/`, `server-icons/`). |
| `s3` | New files are stored in an S3-compatible object store and delivered via pre-signed URLs (or proxied with range support). |

Storage is implemented with the AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) in [`server/src/storage/s3Storage.ts`](server/src/storage/s3Storage.ts:1). Two provider modes are selectable:

| Provider mode | Notes |
|---------------|-------|
| **Generic S3** (`generic_s3`) | Any S3-compatible endpoint. **Tested with Hetzner Object Storage and OVH Object Storage**, and expected to work with most providers thanks to pre-signed URL delivery. The server automatically tries virtual-host and path-style addressing variants (with Hetzner-specific hints) to maximize compatibility. |
| **Cloudflare R2** (`cloudflare_r2`) | Configured from an R2 URL (`https://<account>.<region>.r2.cloudflarestorage.com/<bucket>`), which is parsed into endpoint/region/bucket. |

<details>
<summary><strong>Configuration flow, delivery &amp; background migration</strong></summary>

### Configuration flow

1. Open **Server Settings → Storage** in the client UI (requires the `manage_storage_settings` permission).
   - Need Hetzner Object Storage? Create an account here: https://hetzner.cloud/?ref=JmdXQVT3XHM1
2. Choose a provider mode and enter the credentials:
   - **Generic S3:** Endpoint (e.g. `https://nbg1.your-objectstorage.com`), Region (e.g. `nbg1`), Bucket, Access Key, Secret Key, optional Prefix.
   - **Cloudflare R2:** the R2 URL plus Access Key / Secret Key.
3. Enable S3 and save.

On save, the server validates the configuration by attempting a `HeadBucket` request across the candidate endpoint / region / addressing-style combinations:

- **If validation fails:** storage stays on `data_dir` and a detailed error message is returned (including provider-specific hints).
- **If validation succeeds:** storage switches to `s3` for all **new uploads**.

### Delivery

- Reads (avatars, attachments, folder files) are served via short-lived **pre-signed GET URLs** (expiry clamped between 60 seconds and 24 hours, default 1 hour).
- The server can additionally stream/proxy S3 objects (e.g. server icons) through its own HTTP endpoints with range-request support.

### Background migration

After S3 is activated, RogueCord migrates existing `data_dir` files to S3 in the background:

- progress is tracked on the `servers` row (`storage_migration_status` / `storage_migration_total` / `storage_migration_done` and related columns);
- migrated files are flagged in SQLite (`storage_provider` / `storage_key` / `migrated_to_s3_at`) and skipped on subsequent runs;
- migration errors are logged server-side without interrupting runtime operations.

### Secrets

- S3 credentials are stored **per server in SQLite** (the `servers` table) and are **never printed to logs**.
- The `S3_DEFAULT_*` entries in `server/.env.example` are documentation placeholders only — they are **not** read by the server.

</details>

## Troubleshooting

<details>
<summary><strong>Voice connects but participants can't hear each other</strong></summary>

Mediasoup media uses UDP-only ports `10000–10100`. Make sure that range is open in your firewall and that `MEDIASOUP_ANNOUNCED_IP` is set to a public IP/hostname clients (and Coturn, if used) can reach. Behind NAT, the announced IP must be your public address — not `127.0.0.1`. TCP media fallback is disabled; configure Coturn as described in [TURN Relay (Coturn, UDP only)](#turn-relay-coturn-udp-only) if clients need relayed UDP media.

For diagnosis, inspect the prefixed logs described in [Debug logs and room analytics](#3-debug-logs-and-room-analytics), open the **Full Room Analytics** popup from the voice bandwidth popover, and check `sudo journalctl -u coturn -f`. If Coturn is behind NAT, make sure `external-ip` is set and UDP `3478` plus the relay range are open.
</details>

<details>
<summary><strong>The client can't connect over <code>wss://</code></strong></summary>

The server only serves plain HTTP/WS. Put a TLS-terminating reverse proxy (Caddy, nginx, Traefik, …) in front of it to expose `wss://`. For local testing you can connect directly to `ws://YOUR_SERVER_IP:PORT`.
</details>

<details>
<summary><strong>I lost the admin key</strong></summary>

The single-use admin key is printed on startup **only when no admin account exists yet**. Once it has been claimed, restarting the server will not generate a new one. Recovery requires manually clearing the existing admin association in the SQLite database under `server/data/`.
</details>

<details>
<summary><strong>Where is my data stored?</strong></summary>

Everything lives under `server/data/`: the SQLite database (`roguecord.db`) plus locally stored `files/`, `server-icons/`, and `user-avatars/`. Back up that folder to preserve your server.
</details>

## Contributing

Contributions are welcome! Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a pull request. The repository also includes [`AGENTS.md`](AGENTS.md), which documents the core project conventions — Vue 3 `<script setup>`, Vite, TypeScript, Node.js, SQLite, client-side code-splitting via dynamic `import()`, and the requirement to ship forward-safe migrations whenever the database schema changes.

## Security

RogueCord uses a passwordless, public-key identity model: your private key never leaves your device, and the server only ever stores public keys. If you discover a security vulnerability, please report it responsibly via the [issue tracker](https://github.com/tall1on/roguecord/issues), and avoid sharing exploit details publicly until a fix is available.

## License

This project is licensed under the **GNU AGPL v3**. See [`LICENSE`](LICENSE) for the full text.

Contributions are welcome! Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a pull request. The repository also includes [`AGENTS.md`](AGENTS.md), which documents the core project conventions — Vue 3 `<script setup>`, Vite, TypeScript, Node.js, SQLite, client-side code-splitting via dynamic `import()`, and the requirement to ship forward-safe migrations whenever the database schema changes.

## Security

RogueCord uses a passwordless, public-key identity model: your private key never leaves your device, and the server only ever stores public keys. If you discover a security vulnerability, please report it responsibly via the [issue tracker](https://github.com/tall1on/roguecord/issues), and avoid sharing exploit details publicly until a fix is available.

## License

This project is licensed under the **GNU AGPL v3**. See [`LICENSE`](LICENSE) for the full text.


