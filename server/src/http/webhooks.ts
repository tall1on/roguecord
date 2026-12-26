import type { IncomingMessage, ServerResponse } from 'node:http';
import { getAccess } from '../access';
import { MAX_MESSAGE_LENGTH } from '../messageText';
import { filterMessage } from '../messages/filters';
import { announceMentions, type MentionLimits } from '../messages/mentions';
import { embedText, FormProblem, isObject, readEmbeds, readText, readWebAddress, type RichEmbed } from '../messages/richEmbeds';
import {
  createMessageWithOrigin, deleteMessageById, getOrCreateWebhookUser, getWebhook, markWebhookUsed, type MessageAttachment, type MessageRow, type Webhook
} from '../models';
import { cleanName } from '../names';
import { createRateLimit } from '../rateLimit';
import { isToken } from '../secrets';
import { StorageBusyError, withStorageWrite } from '../storage/storageGate';
import { deleteStoredFiles, sanitizeFileName } from '../ws/shared/files';
import { isBlockedFileName, storeMessageFile } from '../ws/shared/messageFiles';
import { publishMessage } from '../ws/shared/publish';
import { HttpProblem, readBody } from './body';
import { parseMultipart, readBoundary } from './multipart';
import { fromGitHub, fromSlack } from './webhookFormats';

const ROUTE = /^\/api\/(?:v\d{1,2}\/)?webhooks\/([^/]{1,64})\/([^/]{1,128})(?:\/(slack|github))?\/?$/;

const MAX_JSON_BYTES = 1024 * 1024;
/** GitHub describes everything around an event. */
const MAX_GITHUB_BYTES = 8 * 1024 * 1024;
const MAX_FORM_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 10;
const BODY_TIME_MS = 30_000;

/** Like Discord: 5 in 2 seconds, and 30 in a minute. */
const bursts = createRateLimit({ max: 5, windowMs: 2000 });
const minutes = createRateLimit({ max: 30, windowMs: 60_000 });

/** Bodies are kept in memory, so only a few large ones may arrive at the same time. */
const SMALL_BODY_BYTES = 256 * 1024;
const MAX_LARGE_BODIES = 6;
let largeBodies = 0;

type FormFile = { originalName: string; mimeType: string | null; data: Buffer };
type Post = { content: string; name: string; avatarUrl: string | null; embeds: RichEmbed[]; mentions: Omit<MentionLimits, 'ownerId'>; files: FormFile[] };

const tooFast = (waitMs: number) => new HttpProblem(429, 'You are being rate limited.', 0, { retry_after: Math.ceil(waitMs) / 1000, global: false });

function parseJson(text: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new HttpProblem(400, 'The request body contains invalid JSON.', 50109); }
  if (!isObject(value)) throw new HttpProblem(400, 'The request body must be a JSON object.', 50109);
  return value;
}

/** The fields a request has, whichever of the usual ways it was sent, and its files. */
async function readForm(req: IncomingMessage, format: string | undefined): Promise<{ form: Record<string, unknown>; files: FormFile[] }> {
  const contentType = String(req.headers['content-type'] ?? '');
  const boundary = readBoundary(contentType);
  const body = await readBody(req, boundary ? MAX_FORM_BYTES : format === 'github' ? MAX_GITHUB_BYTES : MAX_JSON_BYTES, BODY_TIME_MS);
  if (boundary) {
    const parts = parseMultipart(body, boundary);
    const fields: Record<string, unknown> = {};
    const files: FormFile[] = [];
    for (const { name, fileName, type, data } of parts) {
      if (fileName === null) { if (Object.hasOwn(FIELDS, name)) fields[name] = data.toString('utf8'); }
      else files.push({ originalName: sanitizeFileName(fileName).slice(-200), mimeType: type, data });
    }
    return { form: fromFields(fields), files };
  }
  if (/^application\/x-www-form-urlencoded\b/i.test(contentType)) return { form: fromFields(Object.fromEntries(new URLSearchParams(body.toString('utf8')))), files: [] };
  if (contentType && !/^(application\/(json|[\w.-]+\+json)|text\/plain)\b/i.test(contentType)) throw new HttpProblem(415, 'Send JSON or a multipart form.');
  return { form: parseJson(body.toString('utf8')), files: [] };
}

const FIELDS = { payload_json: 1, payload: 1, content: 1, username: 1, avatar_url: 1 };
const fromFields = ({ payload_json, payload, content, username, avatar_url }: Record<string, unknown>): Record<string, unknown> => {
  const json = payload_json ?? payload;
  return typeof json === 'string' ? parseJson(json) : { content, username, avatar_url };
};

const readIds = (value: unknown, path: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 100 || value.some((id) => typeof id !== 'string')) throw new FormProblem(path, 'Must be a list of up to 100 ids.');
  return value;
};

/** Members and roles unless told otherwise, but everyone only if the program asks for it. */
function readMentions(value: unknown): Post['mentions'] {
  if (value === undefined || value === null) return { everyone: false, users: true, roles: true };
  if (!isObject(value)) throw new FormProblem('allowed_mentions', 'Must be an object.');
  const parse = readIds(value.parse, 'allowed_mentions.parse');
  return {
    everyone: parse.includes('everyone'),
    users: parse.includes('users') || readIds(value.users, 'allowed_mentions.users'),
    roles: parse.includes('roles') || readIds(value.roles, 'allowed_mentions.roles')
  };
}

function readPost(form: Record<string, unknown>, files: FormFile[], webhook: Webhook): Post {
  const content = readText(form.content, 'content', MAX_MESSAGE_LENGTH) ?? '';
  const name = cleanName(readText(form.username, 'username', 80) ?? '') || webhook.name;
  const avatarUrl = readWebAddress(form.avatar_url, 'avatar_url') ?? null;
  const embeds = readEmbeds(form.embeds);
  if (files.length > MAX_FILES) throw new FormProblem('files', `Must be ${MAX_FILES} or fewer in length.`);
  for (const [index, { originalName, data }] of files.entries()) {
    if (isBlockedFileName(originalName)) throw new FormProblem(`files.${index}`, 'This type of file is not allowed.');
    if (!data.length) throw new FormProblem(`files.${index}`, 'The file is empty.');
  }
  if (!content && !embeds.length && !files.length) throw new HttpProblem(400, 'Cannot send an empty message', 50006);
  return { content, name, avatarUrl, embeds, files, mentions: readMentions(form.allowed_mentions) };
}

async function sendPost(webhook: Webhook, post: Post): Promise<{ message: MessageRow; files: MessageAttachment[]; mentions: Awaited<ReturnType<typeof announceMentions>> }> {
  const user = await getOrCreateWebhookUser();
  const channel = (await getAccess()).channel(webhook.channel_id);
  if (channel?.type !== 'text') throw new HttpProblem(404, 'Unknown Channel', 10003);
  const searchText = embedText(post.embeds);
  const refusal = await filterMessage({
    userId: user.id, channelId: channel.id, content: [post.content, searchText].filter(Boolean).join('\n'),
    fileNames: post.files.map(({ originalName }) => originalName), isEdit: false
  });
  if (refusal) throw new HttpProblem(400, refusal, 200000);

  // Reading the body took time, in which the webhook can have been deleted or got another token.
  if ((await getWebhook(webhook.id))?.token_hash !== webhook.token_hash) throw new HttpProblem(404, 'Unknown Webhook', 10015);
  const message = await createMessageWithOrigin({
    channelId: channel.id, userId: user.id, content: post.content, embeds: post.embeds, searchText,
    origin: { webhook_id: webhook.id, name: post.name, avatar_url: post.avatarUrl }
  });
  const files: MessageAttachment[] = [];
  try {
    for (const file of post.files) files.push(await storeMessageFile(message, file));
  } catch (error) {
    await deleteStoredFiles((await deleteMessageById(message.id)));
    throw error;
  }
  const mentions = await announceMentions(message, { ownerId: webhook.owner_id, ...post.mentions });
  await markWebhookUsed(webhook.id);
  await publishMessage(message);
  return { message, files, mentions };
}

/** The answer to `?wait=true`: the parts of a Discord message that programs read. */
const describeMessage = (webhook: Webhook, post: Post, { message, files, mentions }: Awaited<ReturnType<typeof sendPost>>) => ({
  id: message.id,
  type: 0,
  channel_id: message.channel_id,
  webhook_id: webhook.id,
  content: message.content,
  author: { id: webhook.id, username: post.name, avatar: null, discriminator: '0000', bot: true },
  timestamp: new Date(`${message.created_at.replace(' ', 'T')}Z`).toISOString(),
  edited_timestamp: null,
  tts: false,
  pinned: false,
  mention_everyone: mentions.everyone,
  mentions: mentions.users.map((id) => ({ id })),
  mention_roles: mentions.roles,
  attachments: files.map(({ id, original_name, size_bytes, mime_type }) => ({ id, filename: original_name, size: size_bytes, content_type: mime_type })),
  embeds: post.embeds.map(({ image, thumbnail, author, footer, ...embed }) => ({
    type: 'rich', ...embed,
    ...(image ? { image: { url: image } } : {}), ...(thumbnail ? { thumbnail: { url: thumbnail } } : {}),
    ...(author ? { author: { name: author.name, url: author.url, icon_url: author.icon } } : {}),
    ...(footer ? { footer: { text: footer.text, icon_url: footer.icon } } : {})
  }))
});

const sendJson = (res: ServerResponse, status: number, body: object, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};

/** Discord lists what is wrong by the path of the field. The reason is in the message too, because most programs only log that. */
function describeProblem({ path, reason }: FormProblem): HttpProblem {
  const errors = path.split('.').reduceRight<object>((inner, key) => ({ [key]: inner }), { _errors: [{ code: 'INVALID', message: reason }] });
  return new HttpProblem(400, `Invalid Form Body (${path}: ${reason})`, 50035, { errors });
}

function sendProblem(req: IncomingMessage, res: ServerResponse, error: unknown) {
  if (res.headersSent) return res.destroy();
  const problem = error instanceof HttpProblem ? error : error instanceof FormProblem ? describeProblem(error)
    : error instanceof StorageBusyError ? new HttpProblem(503, error.message) : null;
  if (!problem) console.error('Could not post the message of a webhook:', error);
  const { status, message, code, details } = problem ?? new HttpProblem(500, 'Internal Server Error');
  const headers: Record<string, string> = typeof details.retry_after === 'number' ? { 'Retry-After': String(Math.ceil(details.retry_after)) } : {};
  if (!req.complete) {
    // The rest of the body is not wanted, but closing at once would lose the answer.
    const timer = setTimeout(() => req.destroy(), 2000).unref();
    req.on('error', () => {}).on('close', () => clearTimeout(timer)).resume();
  }
  sendJson(res, status, { message, code, ...details }, headers);
}

/** Reads the body, but only if there is room for it. */
async function readFormInTurn(req: IncomingMessage, format: string | undefined) {
  const isLarge = !(Number(req.headers['content-length']) <= SMALL_BODY_BYTES);
  if (!isLarge) return readForm(req, format);
  if (largeBodies >= MAX_LARGE_BODIES) throw tooFast(1000);
  largeBodies++;
  try {
    return await readForm(req, format);
  } finally {
    largeBodies--;
  }
}

async function execute(req: IncomingMessage, res: ServerResponse, url: URL, webhook: Webhook, format: string | undefined) {
  const wait = bursts.claim(webhook.id) || minutes.claim(webhook.id);
  if (wait) throw tooFast(wait);
  const { form, files } = await readFormInTurn(req, format);
  const converted = format === 'slack' ? fromSlack(form) : format === 'github' ? fromGitHub(String(req.headers['x-github-event'] ?? ''), form) : form;
  // An event of GitHub that is not shown.
  if (!converted) return void res.writeHead(204).end();
  const post = readPost(converted, files, webhook);
  const sent = post.files.length ? await withStorageWrite(() => sendPost(webhook, post)) : await sendPost(webhook, post);
  if (format === 'slack') return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
  if (url.searchParams.get('wait') === 'true') return sendJson(res, 200, describeMessage(webhook, post, sent));
  res.writeHead(204).end();
}

/** Answers `/api/webhooks/<id>/<token>`, for programs that know how to post to Discord. False if it is another address. */
export async function handleWebhookRequest(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const [, id = '', token = '', format] = ROUTE.exec(url.pathname) ?? [];
  if (!id) return false;
  try {
    const webhook = await getWebhook(id);
    if (!webhook) throw new HttpProblem(404, 'Unknown Webhook', 10015);
    if (!isToken(token, webhook.token_hash)) throw new HttpProblem(401, 'Invalid Webhook Token', 50027);
    if (req.method === 'GET') sendJson(res, 200, { id, type: 1, name: webhook.name, avatar: null, channel_id: webhook.channel_id, application_id: null });
    else if (req.method === 'POST') await execute(req, res, url, webhook, format);
    else throw new HttpProblem(405, '405: Method Not Allowed');
  } catch (error) {
    sendProblem(req, res, error);
  }
  return true;
}

