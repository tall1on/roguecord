import { ref, watch } from 'vue';
import type { User } from './types';

/** Somebody in a call, with the name and pictures the member list has for them. */
export const withKnownUser = (participant: any, users: readonly User[]) => {
  const known = participant?.id ? users.find((user) => user.id === participant.id) : undefined;
  return known ? {
    ...known,
    ...participant,
    username: known.username,
    avatar_url: known.avatar_url ?? participant.avatar_url ?? null,
    driver_avatar_url: known.driver_avatar_url ?? participant.driver_avatar_url ?? null
  } : participant;
};

export const withKnownUsers = (participants: unknown, users: readonly User[]): any[] =>
  Array.isArray(participants) ? participants.map((participant) => withKnownUser(participant, users)) : [];

export const applyVoiceFlags = (user: any, { isMuted, isDeafened, isServerMuted, isServerDeafened }: any) => {
  Object.assign(user, { isMuted, isDeafened, isServerMuted, isServerDeafened });
};

/** Who is in which call on a server, and since when. */
export const createCallLists = (getUsers: () => readonly User[]) => {
  const participants = ref<Map<string, any[]>>(new Map());
  const startedAt = ref<Map<string, number>>(new Map());

  const setParticipants = (channelId: string, users: any[]) => {
    const next = new Map(participants.value);
    if (users.length) next.set(channelId, users);
    else next.delete(channelId);
    participants.value = next;
  };
  const setStart = (channelId: string, time: number | null | undefined) => {
    if (time == null && !startedAt.value.has(channelId)) return;
    const next = new Map(startedAt.value);
    if (time == null) next.delete(channelId);
    else next.set(channelId, time);
    startedAt.value = next;
  };

  const handle = ({ type, payload }: { type: string; payload: any }) => {
    switch (type) {
      case 'voice_participants_list':
        participants.value = new Map(Object.entries(payload.participants).map(([id, users]) => [id, withKnownUsers(users, getUsers())]));
        startedAt.value = new Map(Object.entries(payload.callStartTimes || {}) as [string, number][]);
        break;
      case 'voice_channel_joined':
        if (payload.started_at != null) setStart(payload.channel_id, payload.started_at);
        break;
      case 'voice_call_started': setStart(payload.channel_id, payload.started_at); break;
      case 'voice_call_ended': setStart(payload.channel_id, null); break;
      case 'user_joined_voice': {
        const present = participants.value.get(payload.channel_id) ?? [];
        if (!present.some(({ id }) => id === payload.user.id)) {
          setParticipants(payload.channel_id, [...present, withKnownUser(payload.user, getUsers())]);
        }
        break;
      }
      case 'user_left_voice': {
        // A takeover briefly empties a call; only voice_call_ended ends its timer.
        const present = participants.value.get(payload.channel_id);
        if (present) setParticipants(payload.channel_id, present.filter(({ id }) => id !== payload.user_id));
        break;
      }
      case 'channel_deleted':
        setParticipants(payload.channel_id, []);
        setStart(payload.channel_id, null);
        break;
      case 'voice_state_updated': {
        const present = participants.value.get(payload.channel_id);
        const user = present?.find(({ id }) => id === payload.user_id);
        if (!user) break;
        applyVoiceFlags(user, payload);
        setParticipants(payload.channel_id, present!);
        break;
      }
    }
  };

  watch(getUsers, (users) => {
    participants.value = new Map([...participants.value].map(([id, present]) => [id, withKnownUsers(present, users)]));
  });

  const clear = () => {
    participants.value = new Map();
    startedAt.value = new Map();
  };
  type Lists = { participants: typeof participants; startedAt: typeof startedAt };
  const copy = (from: Lists) => {
    participants.value = new Map([...from.participants.value].map(([id, users]) => [id, users.map((user) => ({ ...user }))]));
    startedAt.value = new Map(from.startedAt.value);
  };

  return { participants, startedAt, handle, clear, copy };
};

export type CallLists = ReturnType<typeof createCallLists>;
