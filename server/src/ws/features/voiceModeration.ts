import type { HandlerMap } from '../registry';
import { getAccess, type AccessSnapshot } from '../../access';
import { recordAudit } from '../../audit';
import { type Peer, type Room, rooms } from '../../mediasoup';
import { addVoiceRestriction, getUserById, removeVoiceRestriction, type VoiceRestrictionKind } from '../../models';
import { getHighestRolePosition } from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import { allowMove, closingChannels } from '../shared/voiceAdmission';
import {
  applyRestrictions, broadcastVoiceState, loadVoiceRestrictions, refreshPriority, rememberRestriction, restrictionsIn, updateHearing, updateMicrophone
} from '../shared/voiceState';
import { leaveVoiceRoom, removeFromCall } from './voice';
import { refreshWhispers } from './voiceWhisper';

const sendError = (client: ClientConnection, message: string) => client.ws.send(JSON.stringify({ type: 'error', payload: { message } }));

/** Tells the moderator that it worked. Everybody else sees it by its effect. */
const confirm = (client: ClientConnection, channelId: string, userId: string, action: string) => client.ws.send(JSON.stringify({
  type: 'voice_member_updated', payload: { channel_id: channelId, user_id: userId, action }
}));

/** Finds the person a moderator wants to act on. Answers the client and returns null if they may not. */
async function findTarget(client: ClientConnection, payload: any, permission: 'mute_members' | 'deafen_members' | 'move_members') {
  const { userId } = client;
  if (!userId) return null;
  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const targetId = typeof payload?.user_id === 'string' ? payload.user_id : '';
  const access = await getAccess();
  const fail = (message: string) => { sendError(client, message); return null; };
  if (!access.can(userId, channelId, 'view_channel')) return fail('Channel not found');
  if (!access.can(userId, channelId, permission)) return fail('Insufficient permissions');
  const room = rooms.get(channelId);
  const peer = room?.peers.get(targetId);
  if (!room || !peer) return fail('They are not in this call');
  if (getHighestRolePosition(access.rolesOf(targetId)) >= getHighestRolePosition(access.rolesOf(userId))) {
    return fail('You can only do this to members below your highest role');
  }
  return { access, userId, room, peer };
}

const audit = async (actorId: string, action: string, access: AccessSnapshot, room: Room, peer: Peer, details: object = {}) => recordAudit({
  actorId, action, targetType: 'member', targetId: peer.id, targetName: (await getUserById(peer.id))?.username,
  details: { channel_id: room.id, channel_name: access.channel(room.id)?.name, ...details }
});

/**
 * Mutes or deafens somebody, or ends that. It counts on the whole server if the moderator has the right everywhere,
 * and only in this channel otherwise. Whoever has the right in one channel only cannot lift what counts everywhere.
 */
const handleRestrict = async (client: ClientConnection, payload: any) => {
  const kind: VoiceRestrictionKind | null = payload?.kind === 'mute' || payload?.kind === 'deafen' ? payload.kind : null;
  if (!kind || typeof payload.active !== 'boolean') return sendError(client, 'Invalid request');
  const permission = kind === 'mute' ? 'mute_members' : 'deafen_members';
  await loadVoiceRestrictions();
  const target = await findTarget(client, payload, permission);
  if (!target) return;
  const { access, userId, room, peer } = target;
  const everywhere = access.serverPermissions(userId).has(permission);
  const { active } = payload;

  if (active) {
    const restriction = { user_id: peer.id, channel_id: everywhere ? '' : room.id, kind };
    await addVoiceRestriction(restriction, userId);
    rememberRestriction(restriction, true);
  } else {
    const existing = restrictionsIn(peer.id, room.id, kind);
    if (!everywhere && existing.some(({ channel_id }) => !channel_id)) {
      return sendError(client, 'This counts on the whole server, so you cannot lift it here');
    }
    for (const restriction of existing) {
      await removeVoiceRestriction(restriction);
      rememberRestriction(restriction, false);
    }
  }

  for (const other of [...rooms.values()]) {
    const affected = other.peers.get(peer.id);
    if (!affected) continue;
    applyRestrictions(other, affected);
    await Promise.all([updateMicrophone(other, affected), updateHearing(affected)]);
    void broadcastVoiceState(other, affected);
    refreshPriority(access, other, affected);
  }
  await refreshWhispers();
  const action = `${active ? '' : 'un'}${kind}`;
  confirm(client, room.id, peer.id, action);
  await audit(userId, `voice.${action}`, access, room, peer, { everywhere });
};

/** Takes somebody to another channel, also into one they could not join themselves. */
export function moveToChannel(room: Room, peer: Peer, channelId: string, reason: 'moved' | 'afk'): void {
  const client = peer.ownerClient;
  if (!client) return;
  // Older clients cannot follow.
  if (!peer.voiceVersion) return removeFromCall(room, peer, 'moved');
  leaveVoiceRoom(client, { channel_id: room.id });
  allowMove(peer.id, channelId);
  if (client.ws.readyState === 1) client.ws.send(JSON.stringify({
    type: 'voice_moved', payload: { from_channel_id: room.id, channel_id: channelId, reason }
  }));
}

const handleMove = async (client: ClientConnection, payload: any) => {
  const target = await findTarget(client, payload, 'move_members');
  if (!target) return;
  const { access, userId, room, peer } = target;
  const targetId = typeof payload.target_channel_id === 'string' ? payload.target_channel_id : '';
  const channel = access.channel(targetId);
  if (!channel || !access.can(userId, targetId, 'view_channel') || closingChannels.has(targetId)) return sendError(client, 'Channel not found');
  if (!access.can(userId, targetId, 'move_members')) return sendError(client, 'You cannot move members to this channel');
  // A drive channel shares where people are, which nobody else should decide.
  if (channel.type !== 'voice') return sendError(client, 'Members can only be moved to voice channels');
  if (targetId === room.id) return sendError(client, 'They are already in this channel');
  if (!access.can(peer.id, targetId, 'view_channel')) return sendError(client, 'They cannot see this channel');
  moveToChannel(room, peer, targetId, 'moved');
  confirm(client, room.id, peer.id, 'move');
  await audit(userId, 'voice.move', access, room, peer, { to_channel_id: targetId, to_channel_name: channel.name });
};

const handleDisconnect = async (client: ClientConnection, payload: any) => {
  const target = await findTarget(client, payload, 'move_members');
  if (!target) return;
  const { access, userId, room, peer } = target;
  removeFromCall(room, peer, 'disconnected');
  confirm(client, room.id, peer.id, 'disconnect');
  await audit(userId, 'voice.disconnect', access, room, peer);
};

/** Message types this module answers. */
export const voiceModerationHandlers: HandlerMap = {
  voice_restrict_member: handleRestrict,
  voice_move_member: handleMove,
  voice_disconnect_member: handleDisconnect
};
