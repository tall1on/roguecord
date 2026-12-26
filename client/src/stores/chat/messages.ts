import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import { hasMessages } from '../../utils/channelRules';
import { MAX_MESSAGE_LENGTH } from '../../utils/messageText';
import type { ServerPermission } from '../../utils/serverPermissions';
import type {
  ActiveMainPanel, Channel, ChannelMessagePageState, ChannelUnreadState, Message, MessageHandlers, MessageReaction, Thread, User
} from './types';

type MessagesContext = {
  currentUser: Ref<User | null>;
  channels: Ref<Channel[]>;
  activeChannelId: Ref<string | null>;
  activeMainPanel: Ref<ActiveMainPanel>;
  lastError: Ref<string | null>;
  isInboxOpen: () => boolean;
  /** Only threads that the member follows are unread and notify. */
  isFollowed: (threadId: string) => boolean;
  /** Whether a message can be in a thread that this app does not know. */
  hasThreads: () => boolean;
  canInChannel: (channelId: string, permission: ServerPermission) => boolean;
  send: (type: string, payload?: any) => boolean;
  normalizeMessageReactions: (reactions: unknown) => MessageReaction[];
  normalizeIncomingMessage: (message: Message) => Message;
  normalizeIncomingMessages: (messages: Message[]) => Message[];
  playNewMessageNotificationSound: (message: Message) => void;
};

type MessageChange = (message: Message) => Message;

/** A page that is on its way, and what happened meanwhile. The page can be from before or after that. */
type PageRequest = {
  /** Which page it is. Answers to requests that were replaced by another one are ignored. */
  key: string;
  /** The same page can be requested again before it arrives. */
  answers: number;
  added: Map<string, Message>;
  deleted: Set<string>;
  changes: MessageChange[];
};

const NEWEST = 'newest';
const answeredRequest = (payload: any): string => {
  if (payload.request_around_id) return `around:${payload.request_around_id}`;
  if (payload.request_after_id) return `after:${payload.request_after_id}`;
  return payload.is_older_page === true ? `before:${payload.request_before_id}` : NEWEST;
};

const mergeMessages = (first: readonly Message[], second: readonly Message[]): Message[] =>
  [...new Map([...first, ...second].filter((message) => message?.id).map((message) => [message.id, message])).values()];

/** A message whose link preview took longer can arrive after a newer one. */
const insertByTime = (list: Message[], message: Message): Message[] => {
  let index = list.length;
  while (index > 0 && list[index - 1]!.created_at > message.created_at) index--;
  list.splice(index, 0, message);
  return list;
};

/** The messages of the channels that were opened, and which channels have unread ones. */
export const useMessages = ({
  currentUser, channels, activeChannelId, activeMainPanel, lastError, isInboxOpen, isFollowed, hasThreads, canInChannel, send,
  normalizeMessageReactions, normalizeIncomingMessage, normalizeIncomingMessages, playNewMessageNotificationSound
}: MessagesContext) => {
  const messages = ref<Record<string, Message[]>>({}); // channel_id -> Message[]
  const messagePageState = ref<Record<string, ChannelMessagePageState>>({});
  const unreadChannelIds = ref<Set<string>>(new Set());
  const lastMarkedReadMessageByChannel = ref<Record<string, string>>({});

  const channelsWithHiddenHistory = new Set<string>();
  /** Older servers cannot jump, edit, pin, search or delete several messages. */
  const hasMessageTools = ref(false);

  const createDefaultMessagePageState = (): ChannelMessagePageState => ({
    hasMore: false,
    hasNewer: false,
    isLoading: false,
    oldestMessageCreatedAt: null,
    oldestMessageId: null,
    newestMessageCreatedAt: null,
    newestMessageId: null,
    missed: [],
    initialized: false
  });

  /** The page each channel is waiting for. */
  const openRequests = new Map<string, PageRequest>();

  const ensureMessagePageState = (channelId: string): ChannelMessagePageState => {
    if (!messagePageState.value[channelId]) {
      messagePageState.value[channelId] = createDefaultMessagePageState();
    }
    return messagePageState.value[channelId]!;
  };

  const isUnreadEligibleChannel = (channel: Channel | undefined) =>
    !!channel && hasMessages(channel.type) && (channel.type !== 'thread' || isFollowed(channel.id));

  const markChannelUnread = (channelId: string) => {
    const channel = channels.value.find((c) => c.id === channelId);
    if (!isUnreadEligibleChannel(channel)) {
      return;
    }

    if (!isInboxOpen() && activeMainPanel.value.type === 'text' && activeMainPanel.value.channelId === channelId) {
      return;
    }

    const next = new Set(unreadChannelIds.value);
    next.add(channelId);
    unreadChannelIds.value = next;
  };

  const clearChannelUnread = (channelId: string) => {
    if (!unreadChannelIds.value.has(channelId)) {
      return;
    }

    const next = new Set(unreadChannelIds.value);
    next.delete(channelId);
    unreadChannelIds.value = next;
  };

  const removeMessages = (channelId: string, messageIds: readonly string[]) => {
    const request = openRequests.get(channelId);
    if (request) for (const id of messageIds) request.deleted.add(id);
    const removed = new Set(messageIds);
    const pageState = messagePageState.value[channelId];
    if (pageState?.missed.length) pageState.missed = pageState.missed.filter((id) => !removed.has(id));
    const existingMessages = messages.value[channelId];
    if (!existingMessages?.length) return;

    messages.value[channelId] = existingMessages.filter((message) => !removed.has(message.id));
    markActiveChannelReadFromMessages(channelId);
  };

  /** `change` returns the same object for messages it does not concern. */
  const changeMessages = (channelId: string, change: MessageChange) => {
    openRequests.get(channelId)?.changes.push(change);
    const existingMessages = messages.value[channelId];
    if (!existingMessages?.length) return;
    const next = existingMessages.map(change);
    if (next.some((message, index) => message !== existingMessages[index])) messages.value[channelId] = next;
  };

  const markChannelReadOnServer = (channelId: string, message: Message | null | undefined) => {
    if (!message?.id || !message?.created_at) {
      return;
    }

    if (lastMarkedReadMessageByChannel.value[channelId] === message.id) {
      return;
    }

    lastMarkedReadMessageByChannel.value = {
      ...lastMarkedReadMessageByChannel.value,
      [channelId]: message.id
    };

    send('mark_channel_read', {
      channel_id: channelId,
      last_read_message_id: message.id,
      last_read_message_created_at: message.created_at
    });
  };

  const markActiveChannelReadFromMessages = (channelId: string) => {
    if (isInboxOpen() || activeMainPanel.value.type !== 'text' || activeMainPanel.value.channelId !== channelId) {
      return;
    }
    // The end of the list is not the newest message.
    if (messagePageState.value[channelId]?.hasNewer) return;

    const channelMessages = messages.value[channelId] || [];
    const lastMessage = channelMessages.length > 0 ? channelMessages[channelMessages.length - 1] : null;
    clearChannelUnread(channelId);
    markChannelReadOnServer(channelId, lastMessage);
  };

  const applyUnreadStatesFromServer = (incomingStates: ChannelUnreadState[] | undefined) => {
    if (!incomingStates) return;

    const unreadIds = incomingStates
      .filter((state) => state && (state.unread === true || state.unread === 1))
      .map((state) => state.channel_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);

    unreadChannelIds.value = new Set(unreadIds);
  };

  const pruneUnreadChannels = (availableChannels: Channel[]) => {
    const allowedIds = new Set(
      availableChannels
        .filter(isUnreadEligibleChannel)
        .map((c) => c.id)
    );

    unreadChannelIds.value = new Set(
      Array.from(unreadChannelIds.value).filter((id) => allowedIds.has(id))
    );
  };

  const openRequest = (channelId: string, key: string) => {
    ensureMessagePageState(channelId).isLoading = true;
    const request = openRequests.get(channelId);
    if (request?.key === key) request.answers++;
    else openRequests.set(channelId, { key, answers: 1, added: new Map(), deleted: new Set(), changes: [] });
  };

  /** Without the connection, no page arrives anymore. */
  const forgetMessageRequests = () => {
    for (const channelId of openRequests.keys()) ensureMessagePageState(channelId).isLoading = false;
    openRequests.clear();
  };

  const getMessages = (channel_id: string) => {
    openRequest(channel_id, NEWEST);
    send('get_messages', { channel_id });
  };

  const loadOlderMessages = (channel_id: string) => {
    const pageState = ensureMessagePageState(channel_id);
    if (pageState.isLoading || !pageState.initialized || !pageState.hasMore) {
      return false;
    }

    if (!pageState.oldestMessageCreatedAt || !pageState.oldestMessageId) {
      pageState.hasMore = false;
      return false;
    }

    openRequest(channel_id, `before:${pageState.oldestMessageId}`);
    return send('get_messages', {
      channel_id,
      before_created_at: pageState.oldestMessageCreatedAt,
      before_id: pageState.oldestMessageId
    });
  };

  const loadNewerMessages = (channel_id: string) => {
    const pageState = ensureMessagePageState(channel_id);
    if (pageState.isLoading || !pageState.hasNewer || !pageState.newestMessageCreatedAt || !pageState.newestMessageId) return false;
    openRequest(channel_id, `after:${pageState.newestMessageId}`);
    return send('get_messages', {
      channel_id,
      after_created_at: pageState.newestMessageCreatedAt,
      after_id: pageState.newestMessageId
    });
  };

  /** Call it before asking for the messages around one of them. Other pages that are on their way are not used anymore. */
  const expectMessagesAround = (channel_id: string, message_id: string) => openRequest(channel_id, `around:${message_id}`);

  /** After an error: shows the newest messages again if there is nothing else. */
  const giveUpMessagesAround = (channel_id: string, message_id: string) => {
    if (openRequests.get(channel_id)?.key !== `around:${message_id}`) return;
    openRequests.delete(channel_id);
    ensureMessagePageState(channel_id).isLoading = false;
    getMessages(channel_id);
  };

  const isLoadingMessagesForChannel = (channel_id: string) => {
    return ensureMessagePageState(channel_id).isLoading;
  };

  const hasOlderMessagesForChannel = (channel_id: string) => {
    const state = ensureMessagePageState(channel_id);
    return state.initialized && state.hasMore;
  };

  const hasNewerMessagesForChannel = (channel_id: string) => messagePageState.value[channel_id]?.hasNewer === true;
  const missedMessagesOfChannel = (channel_id: string) => messagePageState.value[channel_id]?.missed.length ?? 0;

  const sendMessage = (channel_id: string, content: string, reply_to_message_id?: string | null) => {
    if (content.length > MAX_MESSAGE_LENGTH) throw new Error(`it has more than ${MAX_MESSAGE_LENGTH.toLocaleString()} characters`);
    return send('send_message', { channel_id, content, reply_to_message_id: reply_to_message_id || null });
  };

  const deleteMessage = (channel_id: string, message_id: string) => {
    if (!channel_id || !message_id) {
      lastError.value = 'Channel ID and message ID are required';
      return;
    }

    send('delete_message', { channel_id, message_id });
  };

  const toggleMessageReaction = (channel_id: string, message_id: string, emoji: string) => {
    const normalizedEmoji = emoji.trim();
    if (!channel_id || !message_id || !normalizedEmoji) {
      lastError.value = 'Channel ID, message ID, and emoji are required';
      return;
    }

    send('toggle_message_reaction', { channel_id, message_id, emoji: normalizedEmoji });
  };

  const activeChannelMessages = computed(() => {
    if (activeMainPanel.value.type !== 'text' || !activeChannelId.value) return [];
    return messages.value[activeChannelId.value] || [];
  });

  const handlers: MessageHandlers = {
    messages_list: (payload: any, normalized: boolean) => {
      const channelId = payload.channel_id as string;
      const pageState = ensureMessagePageState(channelId);
      if ('has_newer' in payload) hasMessageTools.value = true;
      const key = answeredRequest(payload);
      const request = openRequests.get(channelId);
      if (request?.key !== key) return;
      if (--request.answers === 0) openRequests.delete(channelId);

      const incoming = normalized && Array.isArray(payload.messages)
        ? payload.messages as Message[]
        : normalizeIncomingMessages((payload.messages || []) as Message[]);
      const upToDate = (list: readonly Message[]) => list
        .filter((message) => !request.deleted.has(message.id))
        .map((message) => request.changes.reduce((current, change) => change(current), message));
      const page = upToDate(incoming);
      const existing = messages.value[channelId] || [];
      const isOlderPage = payload.is_older_page === true;
      const isNewerPage = Boolean(payload.request_after_id);

      if (isOlderPage) {
        messages.value[channelId] = mergeMessages(page, existing);
      } else {
        const list = isNewerPage ? mergeMessages(existing, page) : page;
        pageState.hasNewer = payload.has_newer === true;
        pageState.newestMessageCreatedAt = typeof payload.after_created_at === 'string' ? payload.after_created_at : null;
        pageState.newestMessageId = typeof payload.after_id === 'string' ? payload.after_id : null;
        const listed = new Set(list.map((message) => message.id));
        if (pageState.hasNewer) {
          pageState.missed = [...new Set([...pageState.missed, ...request.added.keys()])].filter((id) => !listed.has(id));
          messages.value[channelId] = list;
        } else {
          // Messages that arrived while the server was still preparing this page are newer than it.
          messages.value[channelId] = upToDate([...request.added.values()]).filter((message) => !listed.has(message.id)).reduce(insertByTime, [...list]);
          pageState.missed = [];
        }
      }

      if (!isNewerPage) {
        pageState.hasMore = payload.has_more === true;
        pageState.oldestMessageCreatedAt = typeof payload.before_created_at === 'string' ? payload.before_created_at : null;
        pageState.oldestMessageId = typeof payload.before_id === 'string' ? payload.before_id : null;
      }
      pageState.initialized = true;
      pageState.isLoading = false;
      if (payload.history_hidden === true) channelsWithHiddenHistory.add(channelId);
      else channelsWithHiddenHistory.delete(channelId);
      markActiveChannelReadFromMessages(channelId);
    },
    new_message: (payload: any, normalized: boolean) => {
      const msg = normalized && payload.message && typeof payload.message === 'object'
        ? payload.message as Message
        : normalizeIncomingMessage(payload.message as Message);
      const channel = channels.value.find(({ id }) => id === msg.channel_id);
      if (!channel && hasThreads()) return;
      const pageState = ensureMessagePageState(msg.channel_id);
      const alreadyPresent = Boolean(messages.value[msg.channel_id]?.some((existing) => existing.id === msg.id));
      if (!messages.value[msg.channel_id]) {
        messages.value[msg.channel_id] = [];
      }
      if (!alreadyPresent) {
        if (pageState.hasNewer) pageState.missed.push(msg.id);
        else insertByTime(messages.value[msg.channel_id]!, msg);
        openRequests.get(msg.channel_id)?.added.set(msg.id, msg);
        if (msg.user_id !== currentUser.value?.id && (channel?.type !== 'thread' || isFollowed(channel.id))) {
          playNewMessageNotificationSound(msg);
        }
      }
      if (!pageState.initialized) {
        pageState.initialized = true;
      }
      if (!isInboxOpen() && activeMainPanel.value.type === 'text' && activeMainPanel.value.channelId === msg.channel_id) {
        if (pageState.hasNewer) return;
        markChannelReadOnServer(msg.channel_id, msg);
        clearChannelUnread(msg.channel_id);
      } else if (msg.user_id !== currentUser.value?.id) {
        markChannelUnread(msg.channel_id);
      }
    },
    message_deleted: (payload: any) => removeMessages(payload.channel_id, [payload.message_id]),
    messages_deleted: (payload: any) => removeMessages(payload.channel_id, Array.isArray(payload.message_ids) ? payload.message_ids : []),
    message_updated: (payload: any, normalized: boolean) => {
      const { id, channel_id, reactions, pinned_at, pinned_by, reply_to_message, ...updated } = normalized
        ? payload.message as Message
        : normalizeIncomingMessage(payload.message as Message);
      changeMessages(channel_id, (message) => {
        if (message.id === id) return { ...message, ...updated };
        const quoted = message.reply_to_message;
        return quoted?.id === id ? { ...message, reply_to_message: { ...quoted, content: updated.content } } : message;
      });
    },
    message_pin_updated: ({ channel_id, message_id, pinned_at, pinned_by }: any) => {
      changeMessages(channel_id, (message) => message.id === message_id ? { ...message, pinned_at, pinned_by } : message);
    },
    poll_updated: ({ channel_id, message_id, poll }: any) => {
      changeMessages(channel_id, (message) => message.id === message_id ? { ...message, poll } : message);
    },
    /** The answer to an own vote has the newest numbers. Those that not everybody may see are kept in the poll store. */
    poll_votes: ({ channel_id, polls }: any) => {
      const newest = new Map<string, any>(polls.map((entry: any) => [entry.message_id, entry]));
      changeMessages(channel_id, (message) => {
        const entry = newest.get(message.id);
        return entry && message.poll ? { ...message, poll: { ...message.poll, voters: entry.voters, counts: message.poll.counts && entry.counts } } : message;
      });
    },
    message_reactions_updated: (payload: any, normalized: boolean) => {
      const reactions = normalized && Array.isArray(payload.reactions)
        ? payload.reactions as MessageReaction[]
        : normalizeMessageReactions(payload.reactions);
      changeMessages(payload.channel_id, (message) => message.id === payload.message_id ? { ...message, reactions } : message);
    }
  };

  const showThread = (thread: Thread) =>
    changeMessages(thread.parent_id, (message) => message.id === thread.starter_message_id ? { ...message, thread } : message);
  const removeThread = (threadId: string, parentId: string) =>
    changeMessages(parentId, (message) => message.thread?.id === threadId ? { ...message, thread: null } : message);

  // Whoever leaves while reading old messages has not seen the new ones.
  watch(() => activeMainPanel.value.type === 'text' ? activeMainPanel.value.channelId : null, (_, previous) => {
    if (previous && missedMessagesOfChannel(previous) > 0) markChannelUnread(previous);
  });

  // The older messages of the open channel appear as soon as the member may read them.
  const showHistoryWhenAllowed = () => {
    const channelId = activeChannelId.value;
    if (channelId && channelsWithHiddenHistory.has(channelId) && canInChannel(channelId, 'read_message_history')) getMessages(channelId);
  };

  const forgetChannelMessages = (channelId: string) => {
    delete messages.value[channelId];
    delete messagePageState.value[channelId];
    openRequests.delete(channelId);
    clearChannelUnread(channelId);
  };

  const resetMessages = () => {
    messages.value = {};
    messagePageState.value = {};
    unreadChannelIds.value = new Set();
    lastMarkedReadMessageByChannel.value = {};
    channelsWithHiddenHistory.clear();
    openRequests.clear();
    hasMessageTools.value = false;
  };

  return {
    messages,
    unreadChannelIds,
    markChannelUnread,
    showThread,
    removeThread,
    activeChannelMessages: activeChannelMessages as ComputedRef<Message[]>,
    clearChannelUnread,
    markActiveChannelReadFromMessages,
    applyUnreadStatesFromServer,
    pruneUnreadChannels,
    getMessages,
    hasMessageTools,
    forgetMessageRequests,
    loadNewestMessages: getMessages,
    loadOlderMessages,
    loadNewerMessages,
    expectMessagesAround,
    giveUpMessagesAround,
    isLoadingMessagesForChannel,
    hasOlderMessagesForChannel,
    hasNewerMessagesForChannel,
    missedMessagesOfChannel,
    sendMessage,
    deleteMessage,
    toggleMessageReaction,
    showHistoryWhenAllowed,
    forgetChannelMessages,
    resetMessages,
    handlers
  };
};
