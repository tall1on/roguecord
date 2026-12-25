import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type { ServerPermission } from '../../utils/serverPermissions';
import type {
  ActiveMainPanel, Channel, ChannelMessagePageState, ChannelUnreadState, Message, MessageHandlers, MessageReaction, User
} from './types';

type MessagesContext = {
  currentUser: Ref<User | null>;
  channels: Ref<Channel[]>;
  activeChannelId: Ref<string | null>;
  activeMainPanel: Ref<ActiveMainPanel>;
  lastError: Ref<string | null>;
  isInboxOpen: () => boolean;
  canInChannel: (channelId: string, permission: ServerPermission) => boolean;
  send: (type: string, payload?: any) => boolean;
  normalizeMessageReactions: (reactions: unknown) => MessageReaction[];
  normalizeIncomingMessage: (message: Message) => Message;
  normalizeIncomingMessages: (messages: Message[]) => Message[];
  playNewMessageNotificationSound: (message: Message) => void;
};

/** The messages of the channels that were opened, and which channels have unread ones. */
export const useMessages = ({
  currentUser, channels, activeChannelId, activeMainPanel, lastError, isInboxOpen, canInChannel, send,
  normalizeMessageReactions, normalizeIncomingMessage, normalizeIncomingMessages, playNewMessageNotificationSound
}: MessagesContext) => {
  const messages = ref<Record<string, Message[]>>({}); // channel_id -> Message[]
  const messagePageState = ref<Record<string, ChannelMessagePageState>>({});
  const unreadChannelIds = ref<Set<string>>(new Set());
  const lastMarkedReadMessageByChannel = ref<Record<string, string>>({});

  const channelsWithHiddenHistory = new Set<string>();

  const createDefaultMessagePageState = (): ChannelMessagePageState => ({
    hasMore: false,
    isLoading: false,
    oldestMessageCreatedAt: null,
    oldestMessageId: null,
    initialized: false
  });

  /** Per channel whose newest page is on its way: messages that were added (true) or deleted (false) meanwhile. */
  const changedWhileLoading = new Map<string, Map<string, boolean>>();

  const ensureMessagePageState = (channelId: string): ChannelMessagePageState => {
    if (!messagePageState.value[channelId]) {
      messagePageState.value[channelId] = createDefaultMessagePageState();
    }
    return messagePageState.value[channelId]!;
  };

  const isUnreadEligibleChannel = (channel: Channel | undefined) => {
    return channel?.type === 'text' || channel?.type === 'rss';
  };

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

  const removeMessageFromChannel = (channelId: string, messageId: string) => {
    if (!channelId || !messageId) {
      return;
    }

    changedWhileLoading.get(channelId)?.set(messageId, false);
    const existingMessages = messages.value[channelId];
    if (!existingMessages?.length) {
      return;
    }

    messages.value[channelId] = existingMessages.filter((message) => message.id !== messageId);
    markActiveChannelReadFromMessages(channelId);
  };

  const updateMessageInChannel = (channelId: string, messageId: string, updater: (message: Message) => Message) => {
    if (!channelId || !messageId) {
      return;
    }

    const existingMessages = messages.value[channelId];
    if (!existingMessages?.length) {
      return;
    }

    let didUpdate = false;
    messages.value[channelId] = existingMessages.map((message) => {
      if (message.id !== messageId) {
        return message;
      }

      didUpdate = true;
      return updater(message);
    });

    if (!didUpdate) {
      return;
    }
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
        .filter((c) => c.type === 'text' || c.type === 'rss')
        .map((c) => c.id)
    );

    unreadChannelIds.value = new Set(
      Array.from(unreadChannelIds.value).filter((id) => allowedIds.has(id))
    );
  };

  const getMessages = (channel_id: string) => {
    const pageState = ensureMessagePageState(channel_id);
    pageState.isLoading = true;
    changedWhileLoading.set(channel_id, new Map());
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

    pageState.isLoading = true;
    send('get_messages', {
      channel_id,
      before_created_at: pageState.oldestMessageCreatedAt,
      before_id: pageState.oldestMessageId
    });
    return true;
  };

  const isLoadingMessagesForChannel = (channel_id: string) => {
    return ensureMessagePageState(channel_id).isLoading;
  };

  const hasOlderMessagesForChannel = (channel_id: string) => {
    const state = ensureMessagePageState(channel_id);
    return state.initialized && state.hasMore;
  };

  const sendMessage = (channel_id: string, content: string, reply_to_message_id?: string | null) => {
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
      const incomingMessages = normalized && Array.isArray(payload.messages)
        ? payload.messages as Message[]
        : normalizeIncomingMessages((payload.messages || []) as Message[]);
      const isOlderPage = payload.is_older_page === true;

      if (isOlderPage) {
        const existingMessages = messages.value[channelId] || [];
        const seen = new Set<string>();
        const merged: Message[] = [];

        for (const message of [...incomingMessages, ...existingMessages]) {
          if (!message?.id || seen.has(message.id)) {
            continue;
          }
          seen.add(message.id);
          merged.push(message);
        }

        messages.value[channelId] = merged;
      } else {
        // Messages that arrived while the server was still preparing this page are newer than it.
        const listed = new Set(incomingMessages.map((message) => message.id));
        const changed = changedWhileLoading.get(channelId);
        messages.value[channelId] = [...incomingMessages.filter((message) => changed?.get(message.id) !== false),
          ...(messages.value[channelId] || []).filter((message) => changed?.get(message.id) && !listed.has(message.id))];
        changedWhileLoading.delete(channelId);
      }

      pageState.hasMore = payload.has_more === true;
      pageState.oldestMessageCreatedAt = typeof payload.before_created_at === 'string' ? payload.before_created_at : null;
      pageState.oldestMessageId = typeof payload.before_id === 'string' ? payload.before_id : null;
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
      const pageState = ensureMessagePageState(msg.channel_id);
      const alreadyPresent = Boolean(messages.value[msg.channel_id]?.some((existing) => existing.id === msg.id));
      if (!messages.value[msg.channel_id]) {
        messages.value[msg.channel_id] = [];
      }
      if (!alreadyPresent) {
        // A message whose link preview took longer can arrive after a newer one.
        const list = messages.value[msg.channel_id]!;
        let index = list.length;
        while (index > 0 && list[index - 1]!.created_at > msg.created_at) index--;
        list.splice(index, 0, msg);
        changedWhileLoading.get(msg.channel_id)?.set(msg.id, true);
        if (msg.user_id !== currentUser.value?.id) {
          playNewMessageNotificationSound(msg);
        }
      }
      if (!pageState.initialized) {
        pageState.initialized = true;
      }
      if (!isInboxOpen() && activeMainPanel.value.type === 'text' && activeMainPanel.value.channelId === msg.channel_id) {
        markChannelReadOnServer(msg.channel_id, msg);
        clearChannelUnread(msg.channel_id);
      } else {
        markChannelUnread(msg.channel_id);
      }
    },
    message_deleted: (payload: any) => {
      const channelId = payload.channel_id as string;
      const messageId = payload.message_id as string;
      removeMessageFromChannel(channelId, messageId);
    },
    message_reactions_updated: (payload: any, normalized: boolean) => {
      const channelId = payload.channel_id as string;
      const messageId = payload.message_id as string;
      const reactions = normalized && Array.isArray(payload.reactions)
        ? payload.reactions as MessageReaction[]
        : normalizeMessageReactions(payload.reactions);
      updateMessageInChannel(channelId, messageId, (existingMessage) => ({
        ...existingMessage,
        reactions
      }));
    }
  };

  // The older messages of the open channel appear as soon as the member may read them.
  const showHistoryWhenAllowed = () => {
    const channelId = activeChannelId.value;
    if (channelId && channelsWithHiddenHistory.has(channelId) && canInChannel(channelId, 'read_message_history')) getMessages(channelId);
  };

  const forgetChannelMessages = (channelId: string) => {
    delete messages.value[channelId];
    delete messagePageState.value[channelId];
    clearChannelUnread(channelId);
  };

  const resetMessages = () => {
    messages.value = {};
    messagePageState.value = {};
    unreadChannelIds.value = new Set();
    lastMarkedReadMessageByChannel.value = {};
    channelsWithHiddenHistory.clear();
  };

  return {
    messages,
    unreadChannelIds,
    activeChannelMessages: activeChannelMessages as ComputedRef<Message[]>,
    clearChannelUnread,
    removeMessageFromChannel,
    updateMessageInChannel,
    markActiveChannelReadFromMessages,
    applyUnreadStatesFromServer,
    pruneUnreadChannels,
    getMessages,
    loadOlderMessages,
    isLoadingMessagesForChannel,
    hasOlderMessagesForChannel,
    sendMessage,
    deleteMessage,
    toggleMessageReaction,
    showHistoryWhenAllowed,
    forgetChannelMessages,
    resetMessages,
    handlers
  };
};
