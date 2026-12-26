import { ref } from 'vue'

/** Set while a private call uses the microphone. Keys and buttons for it then belong to that call. */
export const inPrivateCall = ref(false)
/** Set while there is something to see: a call that rings or runs. */
export const isPrivateCallShown = ref(false)
