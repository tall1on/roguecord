import { FormProblem, isObject } from '../messages/richEmbeds';

/** What other services send, turned into the form that `POST /api/webhooks/…` takes. */
type Form = Record<string, unknown>;

const text = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const object = (value: unknown): Form => isObject(value) ? value : {};
const list = (value: unknown): Form[] => Array.isArray(value) ? value.filter(isObject) : [];
const short = (value: string, max: number): string => value.length > max ? `${value.slice(0, max - 1)}…` : value;
/** Text somebody typed elsewhere, which must not become formatting or mentions here. */
const plain = (value: string): string => value.replace(/[\\*_~|`[\]()<>@#]/g, '\\$&');

const SLACK_COLORS: Record<string, string> = { good: '#2eb67d', warning: '#ecb22e', danger: '#e01e5a' };

/** Slack writes links as <address|label>, and &, < and > as entities. */
const fromSlackText = (value: unknown): string => text(value)
  .replace(/<!(channel|everyone|here)>/g, (_, name) => name === 'here' ? '@here' : '@everyone')
  .replace(/<(https?:[^|>\s]+)\|([^>\n]+)>/g, (_, url, label) => `[${label.replace(/[[\]]/g, '')}](${url})`)
  .replace(/<(https?:[^|>\s]+)>/g, '$1')
  .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,:;!?]|$)/g, '$1**$2**')
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

export function fromSlack(body: Form): Form {
  if (body.attachments !== undefined && !Array.isArray(body.attachments)) throw new FormProblem('attachments', 'Must be a list.');
  const embeds = list(body.attachments).slice(0, 10).map((entry) => {
    const color = text(entry.color).replace(/^(?=[0-9a-f]{6}$)/i, '#');
    const seconds = Number(entry.ts);
    const title = fromSlackText(entry.title);
    const body = [entry.pretext, entry.text].map(fromSlackText).filter(Boolean).join('\n');
    return {
      title, url: entry.title_link,
      description: body || (title || entry.fields || entry.image_url ? undefined : fromSlackText(entry.fallback)),
      color: SLACK_COLORS[color] ?? (/^#[0-9a-f]{6}$/i.test(color) ? color : undefined),
      author: { name: entry.author_name, url: entry.author_link, icon_url: entry.author_icon },
      fields: list(entry.fields).flatMap((field) => {
        const value = fromSlackText(field.value);
        return value ? [{ name: fromSlackText(field.title) || '\u2013', value, inline: field.short === true }] : [];
      }),
      image: entry.image_url, thumbnail: entry.thumb_url,
      footer: { text: entry.footer, icon_url: entry.footer_icon },
      timestamp: entry.ts !== undefined && Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : undefined
    };
  }).filter((embed) => embed.title || embed.description || embed.fields.length || embed.image || embed.author.name);
  return { content: fromSlackText(body.text), username: body.username, avatar_url: body.icon_url, embeds };
}

const GREEN = 0x2ea043, RED = 0xda3633, PURPLE = 0x8957e5, GREY = 0x6e7681, BLUE = 0x388bfd;
const MAX_COMMITS = 8;

function describeCommits(body: Form, repository: string): Form | null {
  const commits = list(body.commits);
  const branch = text(body.ref).replace(/^refs\/(heads|tags)\//, '');
  // New and deleted branches arrive as events of their own.
  if (!commits.length) return null;
  const lines = commits.slice(-MAX_COMMITS).map((commit) => {
    const id = text(commit.id).slice(0, 7);
    const title = plain(short(text(commit.message).split('\n')[0] ?? '', 80));
    return `[${id}](${text(commit.url)}) ${title} – ${plain(text(object(commit.author).name))}`;
  });
  if (commits.length > MAX_COMMITS) lines.unshift(`${commits.length - MAX_COMMITS} earlier commits`);
  return {
    title: `[${repository}:${branch}] ${body.forced === true ? 'Force-pushed: ' : ''}${commits.length} new ${commits.length === 1 ? 'commit' : 'commits'}`,
    url: body.compare, description: short(lines.join('\n'), 4000), color: BLUE
  };
}

/** The most common events of GitHub. Null for those that are not shown. */
function describeEvent(event: string, body: Form): Form | null {
  const repository = text(object(body.repository).full_name);
  const action = text(body.action);
  const entry = (item: Form, kind: string, what: string, color: number, withText = false): Form => ({
    title: `[${repository}] ${kind}${item.number === undefined ? '' : ` #${text(item.number)}`} ${what}: ${text(item.title) || text(item.name)}`,
    url: item.html_url, color, description: withText ? short(text(item.body), 1000) : undefined
  });
  if (event === 'ping') return { title: `[${repository || text(object(body.organization).login)}] Webhook connected`, description: plain(text(body.zen)), color: GREEN };
  if (event === 'push') return describeCommits(body, repository);
  if (event === 'create' || event === 'delete') {
    return { title: `[${repository}] ${event === 'create' ? 'New' : 'Deleted'} ${text(body.ref_type)}: ${text(body.ref)}`, url: object(body.repository).html_url, color: event === 'create' ? GREEN : GREY };
  }
  if (event === 'issues' && ['opened', 'closed', 'reopened'].includes(action)) {
    return entry(object(body.issue), 'Issue', action, action === 'closed' ? PURPLE : GREEN, action === 'opened');
  }
  if (event === 'pull_request' && ['opened', 'closed', 'reopened', 'ready_for_review'].includes(action)) {
    const request = object(body.pull_request);
    const merged = request.merged === true;
    return entry(request, 'Pull request', merged ? 'merged' : action.replaceAll('_', ' '), merged ? PURPLE : action === 'closed' ? RED : GREEN, action === 'opened');
  }
  if (event === 'issue_comment' && action === 'created') {
    const issue = object(body.issue);
    return { ...entry(issue, issue.pull_request ? 'Pull request' : 'Issue', 'has a new comment', GREY), url: object(body.comment).html_url, description: short(text(object(body.comment).body), 1000) };
  }
  if (event === 'release' && action === 'published') {
    const release = object(body.release);
    return { ...entry(release, 'Release', 'published', GREEN, true), title: `[${repository}] Release ${text(release.name) || text(release.tag_name)}` };
  }
  if (event === 'workflow_run' && action === 'completed') {
    const run = object(body.workflow_run);
    const conclusion = text(run.conclusion);
    return { title: `[${repository}:${text(run.head_branch)}] ${text(run.name)}: ${conclusion.replaceAll('_', ' ')}`, url: run.html_url, color: conclusion === 'success' ? GREEN : conclusion === 'failure' ? RED : GREY };
  }
  return null;
}

export function fromGitHub(event: string, body: Form): Form | null {
  const embed = describeEvent(event, body);
  if (!embed) return null;
  const sender = object(body.sender);
  return {
    username: 'GitHub',
    embeds: [{ ...embed, title: short(text(embed.title), 256), author: { name: sender.login, url: sender.html_url, icon_url: sender.avatar_url } }]
  };
}
