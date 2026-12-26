import type { IncomingMessage, ServerResponse } from 'node:http';
import { network } from '../attemptLimit';
import { clientAddress } from '../clientAddress';
import { countMembers, getInvite, getJoinSettings, getServer, getTagSettings } from '../models';
import { createRateLimit } from '../rateLimit';
import { connectionManager } from '../ws/connectionManager';
import { getInviteProblem } from '../ws/shared/joining';
import { HttpProblem, sendJson, skipRestOfBody } from './body';

const requests = createRateLimit({ max: 60, windowMs: 60_000 });
const allRequests = createRateLimit({ max: 600, windowMs: 60_000 });

/** Where apps find the icon on this server. */
function iconAddress(iconPath: string | null, version: string | null | undefined): string | null {
  if (!iconPath || /^(data:|https?:|\/\/)/i.test(iconPath)) return null;
  const path = iconPath.startsWith('s3:') ? `/server-icons/s3/${encodeURIComponent(iconPath.slice(3).trim())}` : iconPath.startsWith('/') ? iconPath : `/${iconPath}`;
  return version ? `${path}?v=${encodeURIComponent(version)}` : path;
}

async function describeServer() {
  const { tag, description, inviteId } = await getTagSettings();
  const server = await getServer();
  // Only a server that shows itself off tells strangers its name.
  if (!tag || !server) throw new HttpProblem(404, 'This server has no tag');
  const invite = inviteId ? await getInvite(inviteId) : undefined;
  return {
    id: server.id, name: server.title, description, icon: iconAddress(server.iconPath, server.updatedAt), tag,
    ...await countMembers(connectionManager.getOnlineUserIds()),
    join: (await getJoinSettings()).mode,
    invite: invite && !await getInviteProblem(invite) ? invite.code : null
  };
}

/** Answers `/api/tag`: what apps show of this server when somebody clicks its tag somewhere else. False if it is another address. */
export async function handleTagRequest(req: IncomingMessage, res: ServerResponse, { pathname }: URL): Promise<boolean> {
  if (pathname !== '/api/tag') return false;
  // The app of somebody who is on another server asks, and nothing of it is secret.
  const headers: Record<string, string> = { 'Access-Control-Allow-Origin': '*' };
  let status = 200;
  let body: object;
  try {
    if (req.method !== 'GET') throw new HttpProblem(405, 'Use GET');
    const wait = requests.claim(network(clientAddress(req))) || allRequests.claim('all');
    if (wait) throw new HttpProblem(429, 'Too many requests');
    body = await describeServer();
  } catch (error) {
    if (!(error instanceof HttpProblem)) console.error('Could not describe the server:', error);
    status = error instanceof HttpProblem ? error.status : 500;
    body = { message: error instanceof HttpProblem ? error.message : 'Internal server error' };
  }
  if (res.destroyed) return true;
  skipRestOfBody(req);
  sendJson(res, status, body, headers);
  return true;
}
