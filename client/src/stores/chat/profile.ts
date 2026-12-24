import { ref, type Ref } from 'vue';
import { readStoredAvatar, readStoredDriverAvatar, removeLegacyStoredAvatar, saveStoredAvatar, saveStoredDriverAvatar } from '../../utils/avatarStorage';
import type { User } from './types';

const readLegacyStoredAvatar = () => {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return window.localStorage.getItem('avatarUrl');
  } catch {
    return null;
  }
};

type LocalProfileContext = {
  ws: Ref<WebSocket | null>;
  isConnected: Ref<boolean>;
  currentUser: Ref<User | null>;
  send: (type: string, payload?: any) => boolean;
};

/** Name, status and pictures as saved on this device. They are sent along when signing in. */
export const useLocalProfile = ({ ws, isConnected, currentUser, send }: LocalProfileContext) => {
  const localUsername = ref<string | null>(localStorage.getItem('username'));
  const localStatusEmoji = ref<string | null>(localStorage.getItem('statusEmoji'));
  const localStatusText = ref<string | null>(localStorage.getItem('statusText'));
  const localAvatar = ref<string | null>(null);
  const localDriverAvatar = ref<string | null>(null);

  const saveLocalUsername = (username: string) => {
    localUsername.value = username;
    localStorage.setItem('username', username);
  };

  const saveLocalStatusEmoji = (statusEmoji: string | null) => {
    const normalizedStatusEmoji = typeof statusEmoji === 'string' && statusEmoji.trim().length > 0
      ? statusEmoji.trim()
      : null;

    localStatusEmoji.value = normalizedStatusEmoji;
    if (normalizedStatusEmoji) {
      localStorage.setItem('statusEmoji', normalizedStatusEmoji);
    } else {
      localStorage.removeItem('statusEmoji');
    }

    if (currentUser.value) {
      currentUser.value = {
        ...currentUser.value,
        status_emoji: normalizedStatusEmoji
      };
    }
  };

  const saveLocalStatusText = (statusText: string | null) => {
    const normalizedStatusText = typeof statusText === 'string' && statusText.trim().length > 0
      ? statusText.trim()
      : null;

    localStatusText.value = normalizedStatusText;
    if (normalizedStatusText) {
      localStorage.setItem('statusText', normalizedStatusText);
    } else {
      localStorage.removeItem('statusText');
    }

    if (currentUser.value) {
      currentUser.value = {
        ...currentUser.value,
        status_text: normalizedStatusText
      };
    }
  };

  const saveStatusPreference = async (input: { statusEmoji: string | null; statusText: string | null }) => {
    saveLocalStatusEmoji(input.statusEmoji);
    saveLocalStatusText(input.statusText);

    if (!ws.value || !isConnected.value) {
      return;
    }

    send('set_status_profile', {
      statusEmoji: localStatusEmoji.value,
      statusText: localStatusText.value
    });
  };

  const initializeStoredAvatar = async () => {
    const storedAvatar = await readStoredAvatar();
    if (storedAvatar !== null) {
      localAvatar.value = storedAvatar;
      removeLegacyStoredAvatar();
      return storedAvatar;
    }

    const legacyStoredAvatar = readLegacyStoredAvatar();
    if (legacyStoredAvatar !== null) {
      localAvatar.value = legacyStoredAvatar;
      await saveStoredAvatar(legacyStoredAvatar);
      removeLegacyStoredAvatar();
      return legacyStoredAvatar;
    }

    localAvatar.value = null;
    removeLegacyStoredAvatar();
    return null;
  };

  const saveLocalAvatar = async (avatarUrl: string | null) => {
    localAvatar.value = avatarUrl;
    await saveStoredAvatar(avatarUrl);
    removeLegacyStoredAvatar();
  };

  const getLocalAvatar = () => localAvatar.value;

  const getAuthAvatarDataUrl = () => {
    if (typeof localAvatar.value !== 'string') {
      return null;
    }

    return /^data:image\/(png|jpeg|gif);base64,/i.test(localAvatar.value)
      ? localAvatar.value
      : null;
  };

  const initializeStoredDriverAvatar = async () => {
    const storedDriverAvatar = await readStoredDriverAvatar();
    localDriverAvatar.value = storedDriverAvatar;
    return storedDriverAvatar;
  };

  const saveLocalDriverAvatar = async (driverAvatarUrl: string | null) => {
    localDriverAvatar.value = driverAvatarUrl;
    await saveStoredDriverAvatar(driverAvatarUrl);
  };

  const getLocalDriverAvatar = () => localDriverAvatar.value;

  const getAuthDriverAvatarDataUrl = () => {
    if (typeof localDriverAvatar.value !== 'string') {
      return null;
    }

    return /^data:image\/(png|jpeg);base64,/i.test(localDriverAvatar.value)
      ? localDriverAvatar.value
      : null;
  };

  void initializeStoredAvatar();
  void initializeStoredDriverAvatar();

  return {
    localUsername,
    localStatusEmoji,
    localStatusText,
    localAvatar,
    localDriverAvatar,
    saveLocalUsername,
    saveLocalStatusEmoji,
    saveLocalStatusText,
    saveStatusPreference,
    initializeStoredAvatar,
    saveLocalAvatar,
    getLocalAvatar,
    getAuthAvatarDataUrl,
    initializeStoredDriverAvatar,
    saveLocalDriverAvatar,
    getLocalDriverAvatar,
    getAuthDriverAvatarDataUrl
  };
};
