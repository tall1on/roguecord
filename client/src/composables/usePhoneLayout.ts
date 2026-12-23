import { onScopeDispose, ref } from 'vue';

// Phones in portrait, and short touch-driven phone screens in landscape, without changing tablet layouts.
const LANDSCAPE_PHONE = '(max-width: 1023px) and (max-height: 500px) and (pointer: coarse)';
export const TOUCH_PHONE_QUERY = `(max-width: 767px) and (pointer: coarse), ${LANDSCAPE_PHONE}`;
// Also narrow desktop windows. Keep in sync with the `phone` variant in style.css.
export const PHONE_LAYOUT_QUERY = `(max-width: 767px), ${LANDSCAPE_PHONE}`;

const useMediaQuery = (text: string) => {
  const query = window.matchMedia(text);
  const matches = ref(query.matches);
  const update = (event: MediaQueryListEvent) => { matches.value = event.matches; };
  // Safari 13 is still included in the client's configured build targets.
  const modernEvents = typeof query.addEventListener === 'function';
  if (modernEvents) query.addEventListener('change', update);
  else query.addListener(update);
  onScopeDispose(() => {
    if (modernEvents) query.removeEventListener('change', update);
    else query.removeListener(update);
  });
  return matches;
};

/** One pane at a time: either the lists or the open channel. */
export const usePhoneLayout = () => useMediaQuery(PHONE_LAYOUT_QUERY);

/** A real phone, for features that depend on the device rather than on the window size. */
export const useTouchPhone = () => useMediaQuery(TOUCH_PHONE_QUERY);
