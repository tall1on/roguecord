import { ref } from 'vue'

/** The open section of the two settings windows, or null while they are closed. */
export const userSettingsSection = ref<string | null>(null)
export const serverSettingsSection = ref<string | null>(null)

export const openUserSettings = (section = 'general') => { userSettingsSection.value = section }

/** Without a section, the first one that the member may use opens. */
export const openServerSettings = (section = '') => { serverSettingsSection.value = section }
