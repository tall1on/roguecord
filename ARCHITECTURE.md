# RogueCord Architecture

This document outlines the architecture for RogueCord, a Discord clone monorepo built with TypeScript, Vue.js + Vite, Mediasoup, a native Node.js HTTPS webserver, and SQLite.

## 1. Project Structure Overview

The repository is a monorepo with the client and the server. [README.md](README.md#repository-structure) lists the folders. Both sides are split by feature:

```text
server/src/
├── permissions.ts          # All rights and how they combine. No imports, because the client uses the same file
├── access.ts               # Who may do what where: a snapshot that is rebuilt after changes
├── models/                 # Database access, one file per topic, exported together from models/index.ts
└── ws/
    ├── handlers.ts         # Dispatcher: message type -> handler
    ├── features/           # One file per feature, each exports a HandlerMap
    └── shared/             # Helpers that several features use (channelAccess, files, voiceRooms, ...)

client/src/
├── features/               # Hooks each feature into the app; index.ts starts them once
├── stores/                 # Pinia stores. chat.ts is assembled from the parts in stores/chat/
├── ui/                     # State of menus, dialogs and settings windows
├── components/
│   ├── chat/               # Message list, message, composer, folder channels
│   ├── dialogs/            # Opened with openDialog()
│   ├── layout/             # Sidebars and the frames of the settings windows
│   ├── settings/           # userSections.ts and serverSections.ts list the pages in user/ and server/
│   ├── ui/                 # DialogFrame, AppDialogs, AppContextMenu
│   └── voice/, drive/
├── utils/, workers/        # Pure logic, and the web workers that run it
└── views/, layouts/
```

### Adding a feature

**Server**
1. Data: a new folder in `prisma/migrations/` with the next number, the same change in `prisma/schema.prisma`, and queries in `models/`. Existing databases are migrated on start, so a migration must also be right for old data. `tests/database.test.ts` checks the number of migrations.
2. Messages: a new file in `ws/features/` exporting a `HandlerMap`, and one line in `ws/handlers.ts`.
3. Rights: check them in the handler with `requireServerPermission` or `requireChannelPermission`. Never trust the client.
4. Sending: `broadcastToChannel` for everything that belongs to a channel, so that nobody hears of channels they cannot see. `connectionManager.broadcastToAuthenticated` is only for what every member may know.
5. Messages in channels: `createMessage` and then `publishMessage` from `ws/shared/publish.ts` post one, `publishMessageUpdate` sends it again. `addMessageExtra(field, load)` puts something of a feature (a poll, say) into every message clients get, live and in the history. `addMessageFilter` can refuse a text; whatever posts or edits for a member asks `filterMessage` first. The `channelEvents` signal in `ws/shared/channelAccess.ts` hears everything that is sent to a channel.
6. At a certain time: `createSchedule` from `schedule.ts` runs what is due in the database, also what was missed while the server was off (polls, events). `createCombiner` from `ws/shared/combine.ts` puts many quick changes into one message.
7. Tests: `tests/harness.ts` starts a real server with an empty database.

**Client**
1. `onServerEvent(type, handler)` from `stores/serverEvents.ts` receives server messages in a store of its own; `onServerReset` clears that store when the app leaves the server. `chatStore.request(type, payload, matcher)` waits for an answer and rejects with the error of the server.
2. `features/<name>.ts` exports a start function, called from `features/index.ts`. It adds menu entries with `addMenuSection(kind, …)`.
3. Dialogs: a component with `DialogFrame`, opened with `openDialog(component, props)`. Settings pages: one entry in `userSections.ts`, `serverSections.ts` or, for the window that edits a channel or category, `channelSections.ts`.
4. Show only what is allowed: `chatStore.canInChannel(channelId, permission)`, `chatStore.canInCategory(categoryId, permission)`, `chatStore.currentUserHasPermission(permission)`.
5. In a message: `addMessageBlock` from `ui/messageBlocks.ts` shows a component under its text (or instead of it, with `replacesText`), `addHeaderAction` a button above the messages. `addMenuSection('composer', …)` adds to the menu of the + next to the message field.
6. Load pages and dialogs with a dynamic `import()`, and move heavy calculations to a worker.

### Several servers at once

The app shows one server at a time, but is connected to more:

- **Private messages.** Everything lives in the worker: `workers/inboxWorker.ts` takes the commands of the page, `workers/inbox/` has one file per topic (delivery, receiving, changes, files, calls). A text has to be readable for version 0.0.14, see `packText` in `utils/inboxContent.ts`; everything else is a kind of its own, which older versions ignore. An edit, a reaction or a deletion is a `Change` (`utils/inboxChanges.ts`): it has a revision, the highest wins, and it is only taken from the person it belongs to, so the order of arrival does not matter.
- **Files and calls in private messages.** The server only passes on what it cannot read. `ws/inboxFiles.ts` keeps encrypted files under random names in `inbox-files` of the data folder (always local: they are short-lived and read in parts). `ws/inboxCalls.ts` gives a call a mediasoup router of its own. The keys come from two secrets in the encrypted messages, and `workers/callMediaWorker.ts` encrypts each frame (`utils/callCrypto.ts`). There is no way around that worker.
- **Background status.** The worker for private messages (`workers/inboxWorker.ts`) keeps a connection to every saved server. With `dm:watch` the server also reports there what is unread and which messages the member wants to be notified of (`ws/watch.ts`). `stores/otherServers.ts` keeps the result for the server list. The rules for notifications are shared: `server/src/notificationRules.ts`, `server/src/plainText.ts`. Whatever changes them for a member emits `memberStateChanged` from `signals.ts`.
- **Calls.** A call survives opening another server. Its connection is then handed from the chat store to `stores/chat/callLink.ts`. Everything about a call uses `stores/callHost.ts` instead of the chat store (users, channels, rights, `send`), and `onCallEvent` instead of `onServerEvent`, because the server of the call may not be the one on the screen.

### Custom emoji, stickers and sounds

All three are rows of the table `expressions`. Their rules (sizes, counts, names) are in `server/src/expressions/rules.ts` and the check of the files in `media.ts`; both have no Node imports, because the client uses them too.

- **Emoji** are stored by id in texts and reactions: `<:name:id>`, or `<a:name:id>` if animated. The name in there is only shown when the emoji is gone. People type and edit `:name:`, which `utils/mentions.ts` converts like a mention.
- **Stickers** are messages with the text `Sticker: name` and a row in `message_stickers`. Old clients, previews, notifications and the search need nothing else.
- **Sounds** are always stored as 16 bit WAV. The client converts what is uploaded, so the server can check the length exactly and every system can play them. `play_sound` only tells the clients of the call what to play.
- **Files** are served under `/expressions/<id>-<hash>` by `storage/expressionFiles.ts` and never change under one address.

### Webhooks and bots

- **Webhooks.** `http/webhooks.ts` answers `/api/webhooks/<id>/<token>`. All of them write as one built-in account; which webhook it was, with the name and picture of that message, is in `message_origins` and reaches clients as `webhook`. The client puts it in place of the author in one spot, `utils/messageOrigins.ts`, so everything that shows `message.user` is right. Next to a name always belongs `AuthorBadge`, or `nameWithBadge` where there is only text.
- **Pictures from elsewhere.** Clients never load an address that somebody else chose. `pictureUrl` from `pictures.ts` makes a signed address on this server, and `remotePictures.ts` loads the picture once, only from public addresses.
- **Bots** are rows in `users` with `is_bot`, so roles and rights work as for members. They sign in with `auth:bot` and use the messages of clients, except for those in `ws/shared/bots.ts`. A new message type that hands out secrets has to be added there. What bots may rely on is in `docs/bots.md`.
- **MCP.** `http/mcp.ts` answers `/api/mcp` for AI assistants: it checks the token of a bot, `mcp/protocol.ts` knows the protocol, and `mcp/tools.ts` the tools. A tool does not work on the database itself. `ask()` sends the message an app would send through `handleMessage`, on a connection that only exists for that moment, so that rights and limits are the same everywhere. Return only fields that are picked by hand: whatever a tool answers leaves the server. If the setting `open_mcp` is on, requests without a token are answered for `GUEST_ID`, which no member has and which therefore has the rights of the role that everybody has. They get `GUEST_TOOLS`; a tool that writes or tells about members must not be in there.
- **Server tags.** The app keeps which tag its member chose (`stores/serverTags.ts`) and tells every server it opens, because servers do not know each other. The server stores the tag as sent (`member_tags`), but shows one of its own the way it looks now and without an address, so that nobody leads members away under the name of their own server. `http/tag.ts` answers `/api/tag` for apps that are on another server; it only says something if the server has a tag. The card checks everything it gets, because a stranger sent it.

### Permissions

A role allows a set of rights. Rights marked with `channel: true` in `SERVER_PERMISSION_METADATA` can be allowed or denied again for a category and for a single channel, for a role or for one member. They apply in this order, and later ones win: all roles together, the category, the channel. Within a category or channel: `all_users`, then the other roles (an allow beats a deny), then the member. Admins can do everything. Without `view_channel` nothing else in a channel is allowed, and to that member the channel does not exist.

Members in a timeout keep their rank, but `TIMEOUT_PERMISSIONS` is all they can still do; the snapshot applies it, so handlers need no check of their own. `access.ts` keeps this calculated for all members. Whatever changes roles, overrides, channels or categories calls `invalidateAccess()`; `syncAccess()` then sends each client what appeared, changed or disappeared for them.

Members who still have to accept the rules of the server (`member_steps`) are limited in the same way. Ask `access.isLimited(userId)` for both, and `timeoutOf` or `mustAcceptRules` only to say why.

### AutoMod

`src/automod/` checks texts and knows nothing of the server: `text.ts` undoes tricks, `words.ts` finds all words of all rules in one pass, `engine.ts` puts the rules together. Every step has to stay linear, because members write the texts. `ws/shared/automod.ts` registers it with `addMessageFilter` and does what a rule asks for. So a new way to write messages is checked as soon as it calls `filterMessage`. Messages of bots and webhooks do not call it. Names that members choose go through `nameProblem`.

### Threads and forums
A thread is a row in `channels` of type `thread` with a row in `threads` (its channel, creator, archive state); a post in a forum is one too. Messages, files, reactions, search and unread states therefore work for threads as for channels. What to know:

- **Rights.** A thread has none of its own. `access.ts` answers for it with those of its channel (`threadPermissions` in `channelRules.ts`), so `canInChannel(threadId, …)` and `broadcastToChannel(threadId, …)` are all that a feature needs. In the client, `chatStore.canInChannel` does the same.
- **Types.** Ask `hasMessages(type)` and `hasThreads(type)` from `channelRules.ts` instead of comparing with `'text'`. The client uses the same file.
- **Lists.** Threads are not in the list of channels that members get. Clients that announce `threads` with `get_channels` get the followed ones and ask for others (`get_threads`, `get_thread_names`, `get_thread`). Older clients get neither threads nor forums. In the client, `chatStore.channels` contains the threads that are known, `activeServerChannels` does not.
- **Followers.** `thread_followers` decides who gets unread states and notifications.
- **Deleting.** `models/threads.ts` and the triggers of the migration `0011_threads` remove what belongs to a thread, also when its channel or category is deleted.

## 2. Database Schema (SQLite)

The server uses SQLite for data storage. Below is the Entity-Relationship diagram and table definitions.

```mermaid
erDiagram
    USERS ||--o{ SERVERS : owns
    USERS ||--o{ SERVER_MEMBERS : joins
    SERVERS ||--o{ SERVER_MEMBERS : has
    SERVERS ||--o{ CATEGORIES : contains
    SERVERS ||--o{ CHANNELS : contains
    CATEGORIES ||--o{ CHANNELS : groups
    CHANNELS ||--o{ MESSAGES : holds
    USERS ||--o{ MESSAGES : sends

    USERS {
        string id PK
        string username
        string avatar_url
        datetime created_at
    }
    SERVERS {
        string id PK
        string name
        string icon_url
        string owner_id FK
        datetime created_at
    }
    SERVER_MEMBERS {
        string server_id PK, FK
        string user_id PK, FK
        datetime joined_at
    }
    CATEGORIES {
        string id PK
        string server_id FK
        string name
        integer position
    }
    CHANNELS {
        string id PK
        string server_id FK
        string category_id FK
        string name
        string type "text or voice"
        integer position
    }
    MESSAGES {
        string id PK
        string channel_id FK
        string user_id FK
        text content
        datetime created_at
    }
```

### Tables
*   **`users`**: Stores user accounts.
*   **`servers`**: Represents a Discord-like server/guild.
*   **`server_members`**: Junction table linking users to the servers they have joined.
*   **`categories`**: Groups channels within a server.
*   **`channels`**: Text or voice channels. `type` distinguishes between the two.
*   **`messages`**: Chat messages sent in text channels.

## 3. API Endpoints & WebSocket Events

Since the server uses a native Node.js HTTPS server, standard HTTP endpoints are minimal, primarily serving the Vite client bundle and handling initial authentication or file uploads. Real-time communication (chat and WebRTC signaling) is handled entirely via WebSockets.

### HTTP Endpoints (Native HTTPS)
*   `GET /`: Serves the Vue.js client application.
*   `GET /assets/*`: Serves static assets.
*   `POST /api/upload`: Handles file/image uploads (e.g., server icons, avatars).

### WebSocket Events (Real-time Communication)

**Client -> Server (Requests/Actions)**
*   `auth`: Authenticate the WebSocket connection with a user token.
*   `server:create`: Create a new server (triggers the popup UI flow).
*   `server:join`: Join a server via an invite URL/code.
*   `message:send`: Send a text message to a specific `channel_id`.
*   `voice:join`: Request to join a voice `channel_id`.
*   `voice:leave`: Leave the current voice channel.
*   `webrtc:signal`: Send Mediasoup signaling data (e.g., `getRouterRtpCapabilities`, `createWebRtcTransport`, `connectWebRtcTransport`, `produce`, `consume`).

**Server -> Client (Broadcasts/Responses)**
*   `ready`: Initial state payload (user data, joined servers, channels).
*   `server:created`: Broadcasted to the creator with the new server details.
*   `server:joined`: Broadcasted when a user successfully joins a server.
*   `message:new`: Broadcasted to all members of a server when a new message is sent.
*   `voice:user_joined`: Broadcasted to users in a voice channel when someone joins.
*   `voice:user_left`: Broadcasted to users in a voice channel when someone leaves.
*   `webrtc:signal_response`: Responses to Mediasoup signaling requests.

## 4. WebRTC Signaling Flow (Mediasoup)

Mediasoup acts as a Selective Forwarding Unit (SFU). The signaling process establishes the WebRTC transports between the client and the Node.js server.

```mermaid
sequenceDiagram
    participant Client
    participant WSServer as WebSocket Server
    participant Mediasoup as Mediasoup Worker/Router

    Note over Client, Mediasoup: 1. Initialization
    Client->>WSServer: voice:join { channel_id }
    WSServer->>Mediasoup: Get or Create Router for channel
    WSServer-->>Client: Router RTP Capabilities

    Note over Client, Mediasoup: 2. Transport Creation
    Client->>Client: Create Mediasoup Device
    Client->>Client: Load RTP Capabilities
    Client->>WSServer: webrtc:signal { action: createWebRtcTransport, direction: send }
    WSServer->>Mediasoup: router.createWebRtcTransport()
    Mediasoup-->>WSServer: Transport Params (id, iceParameters, etc.)
    WSServer-->>Client: Transport Params

    Note over Client, Mediasoup: 3. Transport Connection
    Client->>WSServer: webrtc:signal { action: connectWebRtcTransport, dtlsParameters }
    WSServer->>Mediasoup: transport.connect({ dtlsParameters })
    WSServer-->>Client: Connected

    Note over Client, Mediasoup: 4. Producing Media (Sending Audio)
    Client->>WSServer: webrtc:signal { action: produce, kind: audio, rtpParameters }
    WSServer->>Mediasoup: transport.produce({ kind, rtpParameters })
    Mediasoup-->>WSServer: Producer ID
    WSServer-->>Client: Producer ID
    WSServer->>WSServer: Broadcast voice:user_joined to others in channel

    Note over Client, Mediasoup: 5. Consuming Media (Receiving Audio)
    Note right of WSServer: For each existing Producer in channel:
    WSServer->>Client: webrtc:signal { action: newProducer, producerId }
    Client->>WSServer: webrtc:signal { action: consume, producerId, rtpCapabilities }
    WSServer->>Mediasoup: router.createConsumer()
    Mediasoup-->>WSServer: Consumer Params
    WSServer-->>Client: Consumer Params
    Client->>WSServer: webrtc:signal { action: resumeConsumer, consumerId }
    WSServer->>Mediasoup: consumer.resume()
```

## 5. Authentication Flow (Challenge-Response)

RogueCord uses a decentralized, passwordless authentication system inspired by TeamSpeak. Instead of traditional passwords, users are identified by a cryptographic public key. The private key is generated and stored locally on the client's device (e.g., in `localStorage`).

### Cryptography
- **Algorithm**: ECDSA (Elliptic Curve Digital Signature Algorithm) with the P-256 curve, or Ed25519 if supported by the Web Crypto API.
- **Hashing**: SHA-256 for generating the challenge and hashing the public key for the user ID.

### Flow

```mermaid
sequenceDiagram
    participant Client
    participant WSServer as WebSocket Server
    participant DB as Database

    Note over Client: 1. Key Generation (First Time)
    Client->>Client: Generate ECDSA Key Pair
    Client->>Client: Store Private Key locally
    Client->>Client: Export Public Key (JWK or SPKI)

    Note over Client, WSServer: 2. Registration / Login Request
    Client->>WSServer: auth:request { username, publicKey }
    
    Note over WSServer, DB: 3. Challenge Generation
    WSServer->>DB: Check if user exists by publicKey
    alt User does not exist
        WSServer->>DB: Create User (username, publicKey)
    end
    WSServer->>WSServer: Generate random challenge (nonce)
    WSServer->>WSServer: Store challenge temporarily for this connection
    WSServer-->>Client: auth:challenge { challenge }

    Note over Client: 4. Signing the Challenge
    Client->>Client: Sign challenge with Private Key
    Client->>WSServer: auth:response { signature }

    Note over WSServer, DB: 5. Verification
    WSServer->>WSServer: Verify signature using stored publicKey and challenge
    alt Signature Valid
        WSServer->>WSServer: Mark connection as authenticated
        WSServer-->>Client: authenticated { user }
    else Signature Invalid
        WSServer-->>Client: error { message: "Authentication failed" }
    end
```

### Database Changes
The `users` table requires a new column to store the public key.
- `public_key TEXT UNIQUE NOT NULL`

### WebSocket Payloads

**1. Client Request (`auth:request`)**
```json
{
  "type": "auth:request",
  "payload": {
    "username": "PlayerOne",
    "publicKey": "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE...\n-----END PUBLIC KEY-----"
  }
}
```

**2. Server Challenge (`auth:challenge`)**
```json
{
  "type": "auth:challenge",
  "payload": {
    "challenge": "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1v2w3x4y5z6" // Hex or Base64 encoded random bytes
  }
}
```

**3. Client Response (`auth:response`)**
```json
{
  "type": "auth:response",
  "payload": {
    "signature": "304502201a2b3c...022100f1e2d3..." // Hex or Base64 encoded signature
  }
}
```

**4. Server Success (`authenticated`)**
```json
{
  "type": "authenticated",
  "payload": {
    "user": {
      "id": "user-uuid",
      "username": "PlayerOne",
      "avatar_url": null,
      "created_at": "2023-10-27T10:00:00Z"
    }
  }
}
```
