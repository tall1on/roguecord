import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { usePhoneLayout } from './usePhoneLayout';

const OPEN_HASH = '#open';

/**
 * Phones show either the lists or the open channel/conversation. The choice lives in the URL hash,
 * so the system back button and back gesture return to the lists instead of leaving the app.
 */
export const usePhonePane = () => {
  const route = useRoute();
  const router = useRouter();
  const isPhone = usePhoneLayout();
  const contentOpen = computed(() => !isPhone.value || route.hash === OPEN_HASH);

  const openContent = ({ replace = false } = {}) => {
    if (!isPhone.value || route.hash === OPEN_HASH) return;
    void router[replace ? 'replace' : 'push']({ path: route.path, hash: OPEN_HASH });
  };

  const closeContent = () => {
    if (route.hash !== OPEN_HASH) return;
    // Going back keeps the history free of duplicates; after a reload or a link there may be no list to go back to.
    if (window.history.state?.back === route.path) router.back();
    else void router.replace({ path: route.path });
  };

  return { isPhone, contentOpen, openContent, closeContent };
};
