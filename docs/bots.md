# Webhooks, bots and AI assistants

Three ways for other programs to use a RogueCord server:

- **Webhooks** only post messages. One HTTP request is enough, and most tools that know Discord webhooks work without changes.
- **Bots** sign in like a member, read and write messages, and add commands that start with `/`.
- **AI assistants** use the server through MCP, as one of its bots or, if an admin allows it, as guests who can only read.

All always show a badge next to their name, so nobody can mistake them for a member.

## Webhooks

Whoever may *Manage webhooks* in a text channel makes one under *Edit channel → Webhooks* and copies its address. The address is only shown once, and whoever has it can post. If it gets lost or leaks, make a new one there.

```
https://chat.example.com:1337/api/webhooks/<id>/<token>
```

Put this address wherever a program asks for a Discord webhook.

```js
// webhook.mjs, run with: WEBHOOK_URL=https://… node webhook.mjs
const response = await fetch(`${process.env.WEBHOOK_URL}?wait=true`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    username: 'Build server',
    content: 'Version **1.4** is ready.',
    embeds: [{
      title: 'Build 512', url: 'https://example.com/builds/512', color: 0x2ea043,
      fields: [{ name: 'Branch', value: 'main', inline: true }, { name: 'Time', value: '3 min', inline: true }],
      timestamp: new Date().toISOString()
    }]
  })
});
if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
console.log('posted', (await response.json()).id);
```

### What it takes

| Request | |
| --- | --- |
| `POST …/<id>/<token>` | JSON, or a form with files in `files[0]`, `files[1]`… and the JSON in `payload_json` |
| `POST …/<token>/slack` | The JSON of Slack webhooks, with `text` and `attachments` |
| `POST …/<token>/github` | The events of GitHub: set this as payload URL with the content type `application/json`. Shows pushes, branches, issues, pull requests, comments, releases and finished workflows |
| `GET …/<id>/<token>` | The name and channel of the webhook |

| Field | |
| --- | --- |
| `content` | Text with the usual formatting, up to 4000 characters |
| `username`, `avatar_url` | Name (up to 80 characters) and picture for this message |
| `embeds` | Up to 10 cards, 6000 characters of text in total |
| `allowed_mentions` | Like Discord: `{ "parse": ["users", "roles", "everyone"], "users": [], "roles": [] }` |

An embed has `title` (256), `url`, `description` (4096), `color` (a number), `author` (`name`, `url`, `icon_url`), up to 25 `fields` (`name` 256, `value` 1024, `inline`), `image.url`, `thumbnail.url`, `footer` (`text` 2048, `icon_url`) and `timestamp` (ISO 8601). `attachment://name.png` as a picture shows a file of the same message.

`<@user id>` and `<@&role id>` mention somebody. `@everyone` and `@here` are only text unless `allowed_mentions` contains `everyone` **and** whoever made the webhook may mention everyone in the channel.

Answers: `204`, or `200` with the message for `?wait=true`. `400` says what is wrong in `message`, `401` is a wrong token, `404` an unknown webhook, `413` too large, `429` too fast, with the seconds to wait in `retry_after`. A webhook can post 5 times in 2 seconds and 30 times in a minute. JSON can have 1 MB, a form 25 MB and 10 files.

Pictures (`avatar_url` and those in embeds) are loaded once by the RogueCord server, which passes them on. Readers never contact the address, so it learns nothing about them. PNG, JPG, GIF and WebP up to 8 MB from public addresses on the usual ports work. Pictures in the same network as the server do not; send them as files instead.

Not supported: editing or deleting messages through the webhook, `thread_id`, `components`, `poll` and `tts`. They are ignored or answered with an error.

## Bots

Whoever may *Manage bots* makes one under *Server settings → Bots* and copies its token. The bot can do what its roles allow, in the channels it can see. The token is a password: keep it in the environment, not in the code.

This is a complete bot. It needs Node.js 22 or newer and `npm install ws`.

```js
// bot.mjs, run with: SERVER=wss://chat.example.com:1337 BOT_TOKEN=rcbot_… node bot.mjs
import WebSocket from 'ws';

let me;

function connect() {
  const socket = new WebSocket(process.env.SERVER);
  const send = (type, payload) => socket.send(JSON.stringify({ type, payload }));

  const handlers = {
    authenticated({ user }) {
      me = user;
      console.log(`signed in as ${user.username}`);
      send('set_commands', { commands: [
        { name: 'roll', description: 'Rolls a dice', options: [{ name: 'sides', description: 'How many sides', type: 'integer' }] },
        { name: 'whoami', description: 'Shows your id, only to you' }
      ] });
    },
    commands_set: ({ count }) => console.log(`${count} commands are ready`),
    command_used({ id, name, options, user }) {
      if (name === 'roll') {
        const sides = Math.max(2, options.sides ?? 6);
        send('answer_command', { id, content: `<@${user.id}> rolled **${1 + Math.floor(Math.random() * sides)}** of ${sides}` });
      } else send('answer_command', { id, content: `You are \`${user.id}\``, private: true });
    },
    new_message({ message }) {
      // Never answer other programs, or two bots talk forever.
      if (message.user_id === me.id || message.user?.is_bot || message.webhook) return;
      if (!message.mentions.users.includes(me.id)) return;
      send('send_message', { channel_id: message.channel_id, reply_to_message_id: message.id, content: 'Hello! Type `/` to see what I can do.' });
    },
    error({ message }) {
      console.error(message);
      if (!me) process.exit(1);
    }
  };

  socket.on('open', () => send('auth:bot', { token: process.env.BOT_TOKEN }));
  socket.on('message', (data) => {
    const { type, payload } = JSON.parse(data);
    handlers[type]?.(payload);
  });
  socket.on('error', (error) => console.error(error.message));
  // 4003: the bot was deleted, or its token was replaced.
  socket.on('close', (code) => code === 4003 ? process.exit(1) : setTimeout(connect, 5000));
}

connect();
```

### The protocol

Everything is a JSON text message `{ "type": …, "payload": … }` over one WebSocket. The server answers mistakes with `error` and `{ message }`. Unknown types are ignored, so skip what you do not know: the server sends bots more than what is listed here, and only the types below stay as they are.

After `auth:bot` with `{ token }`, the server sends `authenticated` with the account of the bot in `user`, then `member_list`. Messages arrive from then on. A failed sign-in is an `error`, and the connection stays signed out. After 20 wrong tokens in 10 minutes, an address has to wait.

| Send | Payload | Answer |
| --- | --- | --- |
| `send_message` | `channel_id`, `content`, optional `reply_to_message_id`, `embeds`, `request_id` | `message_sent` with `request_id`, `channel_id`, `message_id` |
| `edit_message` | `channel_id`, `message_id`, `content`, optional `embeds` (without it, they stay) | `message_edit_success` |
| `delete_message` | `channel_id`, `message_id` | `message_deleted` |
| `toggle_message_reaction` | `channel_id`, `message_id`, `emoji` | `message_reaction_toggled` |
| `get_channels` | | `channels_list` |
| `get_messages` | `channel_id` | `messages_list` with the newest `messages` |
| `set_commands` | `commands` (replaces all) | `commands_set` with `count` |
| `answer_command` | `id`, `content`, optional `embeds`, `private` | `command_answered` with `message_id`, or null if private |

Embeds have the same form as those of webhooks.

A thread is a channel with the type `thread` and the id of its channel in `parent_id`; the posts of a forum are threads too. Bots only hear of them after `get_channels` with `{ "threads": true }`. Then `new_message` also comes from threads, and everything above works in them.

| Receive | Payload |
| --- | --- |
| `member_list` | `members`, each with `id`, `username`, `role_ids`, `is_bot` |
| `channels_list` | `channels`, each with `id`, `name`, `type`; only those the bot can see. Also comes when they change |
| `new_message`, `message_updated` | `message` with `id`, `channel_id`, `user_id`, `user`, `content`, `mentions`, `attachments`, `created_at`, and `webhook` or `command` if it has one. The bot gets its own messages too |
| `message_deleted` | `channel_id`, `message_id` |
| `message_reactions_updated` | `channel_id`, `message_id`, `reactions` |
| `command_used` | `id`, `name`, `options`, `channel_id`, `user` (`id`, `username`, `role_ids`), `answer_within_ms` |

### Commands

A bot can have 50 commands. Names have 1 to 32 lower case letters, digits, `-` or `_`, descriptions up to 100 characters. A command has up to 10 `options` with `name`, `description`, `type` and, if wanted, `required`. The types are `string`, `integer`, `number`, `boolean`, `user`, `channel` and `role`; the last three arrive as ids. Values are already checked, and options that were left empty are missing.

Commands are stored, so they stay in the list while the bot is offline. Members can use them where they may write and the bot can see the channel.

Answer once, within 15 seconds, or the member is told that the bot did not answer. If something takes longer, answer at once and edit the message later, whose id is in `command_answered`. With `private: true` only the member sees the answer, until they reload. The server does not check whether a member should be allowed to use a command: look at `user.role_ids` for that.

### What bots cannot do

Send or read private messages, use commands of other bots, vote in polls, say that they are interested in an event, manage bots, and make webhooks or privilege keys. Kicking or banning a bot deletes it with its token.

AutoMod does not check what bots and webhooks write, and bots do not have to accept the rules of the server.

## AI assistants (MCP)

The server speaks the [Model Context Protocol](https://modelcontextprotocol.io), so assistants such as Claude can read and write on it without a program in between. Make a bot under *Server settings → Bots*, give it the roles it needs, and connect the assistant with its token:

```
https://chat.example.com:1337/api/mcp
Authorization: Bearer rcbot_…
```

For Claude Code, this is one command, which the settings also show with the token filled in:

```
claude mcp add --transport http roguecord https://chat.example.com:1337/api/mcp --header "Authorization: Bearer rcbot_…"
```

Most other programs want the same two things, often in a file:

```json
{ "mcpServers": { "roguecord": { "type": "http", "url": "https://chat.example.com:1337/api/mcp", "headers": { "Authorization": "Bearer rcbot_…" } } } }
```

| Tool | |
| --- | --- |
| `list_channels`, `list_threads`, `list_members` | What there is, with ids |
| `read_messages` | 25 messages of a channel or thread, and the older, newer or surrounding ones |
| `search_messages` | By words, author, channel, time, and whether there is a file, picture or link |
| `send_message`, `edit_message`, `delete_message` | Edits only its own messages; deletes those of others only with the right to manage messages |
| `set_reaction` | Adds or removes its own reaction |
| `create_thread` | A thread in a channel, or a post in a forum |

### Reading without a token

*Server settings → AI Assistants → Let every assistant read public channels* opens the same address for assistants without a token. It is off until somebody who may manage the server settings turns it on. The page lists the channels it is about.

An assistant is then a guest: it sees what a new member without roles sees, so the channels where the role that everybody has may view the channel and read the history. Of the other channels it can see, such as voice channels, it learns the names and topics. It has the tools `list_channels`, `list_threads`, `read_messages` and `search_messages`, but not the list of members, and it cannot write. This also applies if new members need an invite or a password, and to all old messages. A guest can send 60 requests per minute from one address, all guests together 600. Banned addresses are refused.

```
claude mcp add --transport http roguecord https://chat.example.com:1337/api/mcp
```

### What to know

- **Rights.** The assistant can do what the bot can do, and everything appears under the name of the bot. Hide a channel from the bot, and it does not exist for the assistant. Private messages are out of reach.
- **Privacy.** What an assistant reads goes to whoever runs it. Only let it see channels where that is fine, and tell your members.
- **Members can write to it.** A message can contain text that tries to give the assistant orders. It is told to ignore them, but that is no guarantee, so give the bot no rights whose misuse would hurt, and let the assistant ask before it writes.
- **Limits.** 120 requests and 30 changes per minute for each bot. The bot does not appear online because of them.
- **Not possible.** Assistants are not told when something happens; they have to ask again. Files show up with their name and size, but not their content. Programs that only offer to sign in in the browser (OAuth) and take no token cannot connect. Requests from websites are refused.

It supports the versions `2026-07-28`, `2025-11-25` and `2025-06-18` of the protocol, over HTTP without sessions.
