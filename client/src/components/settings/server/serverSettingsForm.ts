import { computed, inject, onMounted, onUnmounted, provide, ref, watch, type InjectionKey } from 'vue'
import { useChatStore, type ServerPermission } from '../../../stores/chat'
import { imageBlobToDataUrl } from '../../../utils/imageWorkerClient'

export const DEFAULT_ROLE_COLOR = '#9ca3af'

/** The sections that share one Save button: overview, roles and storage. */
const createServerSettingsForm = () => {
  const chatStore = useChatStore()
  const s3ConnectionTestState = ref<'idle' | 'testing' | 'success' | 'error'>('idle')
  const s3ConnectionTestMessage = ref<string | null>(null)
  const s3LastSuccessfulFingerprint = ref<string | null>(null)
  const serverSettingsSaveMessage = ref<string | null>(null)
  const serverSettingsSaveError = ref<string | null>(null)
  const serverSettingsStorageSavePending = ref(false)
  const serverSettingsStorageMigrationLock = ref(false)
  const serverIconDataUrl = ref<string | null>(null)
  const removeServerIcon = ref(false)
  const serverIconPreviewUrl = ref<string | null>(null)
  const serverIconError = ref<string | null>(null)
  let serverIconSelectionToken = 0

  const serverSettingsForm = ref({
    title: '',
    rulesChannelId: '',
    welcomeChannelId: '',
    roles: [] as Array<{
      id: string
      key: string
      name: string
      color: string
      permissions: ServerPermission[]
      isDefault: boolean
      isDeletable: boolean
      position: number
    }>,
    storage: {
      storageType: 'data_dir' as 'data_dir' | 's3',
      provider: 'generic_s3' as 'generic_s3' | 'cloudflare_r2',
      providerUrl: '',
      endpoint: '',
      region: '',
      bucket: '',
      accessKey: '',
      secretKey: '',
      prefix: '',
      hasAccessKey: false,
      hasSecretKey: false,
      status: 'data_dir' as 'data_dir' | 's3',
      lastError: null as string | null
    }
  })

  const canManageServerSettings = computed(() => chatStore.currentUserHasPermission('manage_server_settings'))
  const canManageStorageSettings = computed(() => chatStore.currentUserHasPermission('manage_storage_settings'))
  const canManageRoles = computed(() => chatStore.currentUserHasPermission('manage_roles'))

  const populateServerSettingsStorageForm = () => {
    const storageSettings = chatStore.serverStorageSettings
    serverSettingsForm.value.storage.storageType = storageSettings.storageType
    serverSettingsForm.value.storage.provider = storageSettings.s3.provider
    serverSettingsForm.value.storage.providerUrl = storageSettings.s3.providerUrl
    serverSettingsForm.value.storage.endpoint = storageSettings.s3.endpoint
    serverSettingsForm.value.storage.region = storageSettings.s3.region
    serverSettingsForm.value.storage.bucket = storageSettings.s3.bucket
    serverSettingsForm.value.storage.prefix = storageSettings.s3.prefix
    serverSettingsForm.value.storage.hasAccessKey = storageSettings.s3.hasAccessKey
    serverSettingsForm.value.storage.hasSecretKey = storageSettings.s3.hasSecretKey
    serverSettingsForm.value.storage.accessKey = ''
    serverSettingsForm.value.storage.secretKey = ''
    serverSettingsForm.value.storage.status = storageSettings.storageType
    serverSettingsForm.value.storage.lastError = storageSettings.storageLastError
  }

  const populateServerRoleSettingsForm = () => {
    serverSettingsForm.value.roles = chatStore.serverRoles.map((role) => ({
      id: role.id,
      key: role.key,
      name: role.name,
      color: role.color || DEFAULT_ROLE_COLOR,
      permissions: [...role.permissions],
      isDefault: role.isDefault,
      isDeletable: role.isDeletable,
      position: role.position
    }))
  }

  const getCurrentStorageFingerprint = () => {
    const storage = serverSettingsForm.value.storage
    return JSON.stringify({
      storageType: storage.storageType,
      provider: storage.provider,
      providerUrl: storage.providerUrl.trim(),
      endpoint: storage.endpoint.trim(),
      region: storage.region.trim(),
      bucket: storage.bucket.trim(),
      accessKeyChanged: storage.accessKey.trim().length > 0,
      secretKeyChanged: storage.secretKey.trim().length > 0,
      prefix: storage.prefix.trim()
    })
  }

  const hasStorageSettingsChanges = computed(() => {
    const currentStorage = chatStore.serverStorageSettings
    const formStorage = serverSettingsForm.value.storage

    const currentFingerprint = JSON.stringify({
      storageType: currentStorage.storageType,
      provider: currentStorage.s3.provider,
      providerUrl: (currentStorage.s3.providerUrl || '').trim(),
      endpoint: (currentStorage.s3.endpoint || '').trim(),
      region: (currentStorage.s3.region || '').trim(),
      bucket: (currentStorage.s3.bucket || '').trim(),
      hasAccessKey: currentStorage.s3.hasAccessKey,
      hasSecretKey: currentStorage.s3.hasSecretKey,
      prefix: (currentStorage.s3.prefix || '').trim()
    })

    const nextFingerprint = JSON.stringify({
      storageType: formStorage.storageType,
      provider: formStorage.provider,
      providerUrl: formStorage.providerUrl.trim(),
      endpoint: formStorage.endpoint.trim(),
      region: formStorage.region.trim(),
      bucket: formStorage.bucket.trim(),
      hasAccessKey: formStorage.accessKey.trim().length > 0 ? true : currentStorage.s3.hasAccessKey,
      hasSecretKey: formStorage.secretKey.trim().length > 0 ? true : currentStorage.s3.hasSecretKey,
      prefix: formStorage.prefix.trim()
    })

    return currentFingerprint !== nextFingerprint
  })

  const hasGeneralSettingsChanges = computed(() => {
    const server = chatStore.server
    if (!server) {
      return false
    }

    const currentTitle = (server.title || server.name || '').trim()
    const nextTitle = serverSettingsForm.value.title.trim()
    const currentRulesChannelId = server.rulesChannelId || ''
    const nextRulesChannelId = serverSettingsForm.value.rulesChannelId || ''
    const currentWelcomeChannelId = server.welcomeChannelId || ''
    const nextWelcomeChannelId = serverSettingsForm.value.welcomeChannelId || ''

    return (
      currentTitle !== nextTitle ||
      currentRulesChannelId !== nextRulesChannelId ||
      currentWelcomeChannelId !== nextWelcomeChannelId
    )
  })

  const hasRoleSettingsChanges = computed(() => {
    const currentRoles = chatStore.serverRoles
    const nextRoles = serverSettingsForm.value.roles

    if (currentRoles.length !== nextRoles.length) {
      return true
    }

    return currentRoles.some((role, index) => {
      const nextRole = nextRoles[index]
      if (!nextRole || nextRole.id !== role.id) {
        return true
      }

      const nextName = nextRole.name.trim()
      const nextColor = (nextRole.color || '').trim().toLowerCase()
      const currentColor = (role.color || DEFAULT_ROLE_COLOR).trim().toLowerCase()
      const currentPermissions = role.permissions.join('\u0000')
      const nextPermissions = nextRole.permissions.join('\u0000')

      return nextName !== role.name || nextColor !== currentColor || nextPermissions !== currentPermissions || nextRole.position !== role.position
    })
  })

  const hasServerSettingsChanges = computed(() =>
    hasGeneralSettingsChanges.value ||
    hasRoleSettingsChanges.value ||
    hasStorageSettingsChanges.value ||
    Boolean(serverIconDataUrl.value) ||
    removeServerIcon.value
  )

  const isStorageModeSwitchPending = computed(() => {
    const currentStorageType = chatStore.serverStorageSettings.storageType
    const nextStorageType = serverSettingsForm.value.storage.storageType
    return hasStorageSettingsChanges.value && currentStorageType !== nextStorageType
  })

  const isServerSettingsStorageLocked = computed(() =>
    serverSettingsStorageSavePending.value ||
    serverSettingsStorageMigrationLock.value ||
    chatStore.serverStorageSettings.migration.status === 'running'
  )

  const serverSettingsSaveDisabled = computed(() => !canSaveServerSettings.value || isServerSettingsStorageLocked.value)

  const serverSettingsSaveButtonLabel = computed(() => {
    if (serverSettingsStorageSavePending.value) {
      return 'Saving storage changes...'
    }

    if (chatStore.serverStorageSettings.migration.status === 'running') {
      return 'Storage migration running...'
    }

    if (serverSettingsStorageMigrationLock.value) {
      return 'Waiting for migration status...'
    }

    return 'Save Changes'
  })

  const canSaveServerSettings = computed(() => {
    if (!hasStorageSettingsChanges.value) {
      return true
    }

    if (serverSettingsForm.value.storage.storageType !== 's3') {
      return true
    }

    return s3ConnectionTestState.value === 'success' && s3LastSuccessfulFingerprint.value === getCurrentStorageFingerprint()
  })

  watch(
    () => serverSettingsForm.value.storage.provider,
    (provider) => {
      if (provider === 'cloudflare_r2') {
        serverSettingsForm.value.storage.endpoint = ''
        serverSettingsForm.value.storage.region = ''
        serverSettingsForm.value.storage.bucket = ''
        return
      }

      serverSettingsForm.value.storage.providerUrl = ''
    }
  )

  const resetServerSettingsStorageLock = () => {
    serverSettingsStorageSavePending.value = false
    serverSettingsStorageMigrationLock.value = false
  }

  const handleTestStorageConnection = async () => {
    if (!canManageStorageSettings.value) return

    serverSettingsSaveError.value = null
    serverSettingsSaveMessage.value = null
    s3ConnectionTestState.value = 'testing'
    s3ConnectionTestMessage.value = 'Testing storage connection...'

    const result = await chatStore.testServerStorageSettings({
      storageType: serverSettingsForm.value.storage.storageType,
      s3: serverSettingsForm.value.storage.storageType === 's3'
        ? {
            provider: serverSettingsForm.value.storage.provider,
            providerUrl: serverSettingsForm.value.storage.providerUrl,
            endpoint: serverSettingsForm.value.storage.endpoint,
            region: serverSettingsForm.value.storage.region,
            bucket: serverSettingsForm.value.storage.bucket,
            accessKey: serverSettingsForm.value.storage.accessKey,
            secretKey: serverSettingsForm.value.storage.secretKey,
            prefix: serverSettingsForm.value.storage.prefix
          }
        : undefined
    })

    if (result.ok) {
      s3ConnectionTestState.value = 'success'
      s3ConnectionTestMessage.value = result.message
      s3LastSuccessfulFingerprint.value = getCurrentStorageFingerprint()
      return
    }

    s3ConnectionTestState.value = 'error'
    s3ConnectionTestMessage.value = result.message
    s3LastSuccessfulFingerprint.value = null
  }

  const getRoleReorderUpdates = () => {
    return serverSettingsForm.value.roles
      .filter((role) => !role.isDefault && role.key !== 'admin' && role.key !== 'all_users')
      .filter((role) => {
        const currentRole = chatStore.serverRoles.find((entry) => entry.id === role.id)
        return currentRole && currentRole.position !== role.position
      })
      .map((role) => ({
        id: role.id,
        position: role.position
      }))
  }

  const handleCreateServerRole = (payload: { name: string; color: string | null; permissions: ServerPermission[] }) => {
    if (!chatStore.server?.id || !canManageRoles.value) return

    serverSettingsSaveError.value = null
    serverSettingsSaveMessage.value = 'Creating role...'
    chatStore.createServerRole(chatStore.server.id, payload.name, payload.color, payload.permissions)
  }

  const handleDeleteServerRole = (roleId: string) => {
    if (!chatStore.server?.id || !canManageRoles.value) return

    serverSettingsSaveError.value = null
    serverSettingsSaveMessage.value = 'Deleting role...'
    chatStore.deleteServerRole(chatStore.server.id, roleId)
  }

  const handleMoveServerRole = (payload: { roleId: string; direction: 'up' | 'down' }) => {
    if (!canManageRoles.value) return

    const rolesByPosition = [...serverSettingsForm.value.roles]
      .filter((role) => !role.isDefault && role.key !== 'admin' && role.key !== 'all_users')
      .sort((left, right) => left.position - right.position || left.name.localeCompare(right.name))
    const currentIndex = rolesByPosition.findIndex((role) => role.id === payload.roleId)
    const targetIndex = payload.direction === 'up' ? currentIndex + 1 : currentIndex - 1
    const movingRole = rolesByPosition[currentIndex]
    const targetRole = rolesByPosition[targetIndex]

    if (!movingRole || !targetRole) return

    const movingServerRole = chatStore.serverRoles.find((role) => role.id === movingRole.id)
    const targetServerRole = chatStore.serverRoles.find((role) => role.id === targetRole.id)
    if (!chatStore.canManageServerRole(movingServerRole) || !chatStore.canManageServerRole(targetServerRole)) {
      return
    }

    const movingPosition = movingRole.position
    movingRole.position = targetRole.position
    targetRole.position = movingPosition
    serverSettingsForm.value.roles = [...serverSettingsForm.value.roles].sort((left, right) => left.position - right.position || left.name.localeCompare(right.name))
  }

  const saveServerSettings = async () => {
    if (!chatStore.server) {
      return
    }

    if (isServerSettingsStorageLocked.value) {
      return
    }

    serverSettingsSaveError.value = null
    serverSettingsSaveMessage.value = null

    const wantsGeneralSave = hasGeneralSettingsChanges.value || Boolean(serverIconDataUrl.value) || removeServerIcon.value
    const wantsStorageSave = hasStorageSettingsChanges.value
    const wantsRoleSave = hasRoleSettingsChanges.value

    if (wantsGeneralSave && !canManageServerSettings.value) {
      serverSettingsSaveError.value = 'You do not have permission to change general server settings.'
      return
    }

    if (wantsStorageSave && !canManageStorageSettings.value) {
      serverSettingsSaveError.value = 'You do not have permission to change storage settings.'
      return
    }

    if (wantsRoleSave && !canManageRoles.value) {
      serverSettingsSaveError.value = 'You do not have permission to manage roles.'
      return
    }

    const nextStoragePayload = wantsStorageSave
        ? {
          storageType: serverSettingsForm.value.storage.storageType,
          s3: serverSettingsForm.value.storage.storageType === 's3'
            ? {
                provider: serverSettingsForm.value.storage.provider,
                providerUrl: serverSettingsForm.value.storage.providerUrl,
                endpoint: serverSettingsForm.value.storage.endpoint,
                region: serverSettingsForm.value.storage.region,
                bucket: serverSettingsForm.value.storage.bucket,
                accessKey: serverSettingsForm.value.storage.accessKey,
                secretKey: serverSettingsForm.value.storage.secretKey,
                prefix: serverSettingsForm.value.storage.prefix
              }
            : undefined
        }
      : undefined

    if (nextStoragePayload && !canSaveServerSettings.value) {
      serverSettingsSaveError.value = 'Run a successful storage connection test before saving.'
      return
    }

    if (isStorageModeSwitchPending.value) {
      serverSettingsStorageSavePending.value = true
      serverSettingsStorageMigrationLock.value = true
    }

    try {
      const roleReorderUpdates = canManageRoles.value ? getRoleReorderUpdates() : []
      if (roleReorderUpdates.length > 0) {
        chatStore.reorderServerRoles(chatStore.server.id, roleReorderUpdates)
      }

      const updatedRoleCount = canManageRoles.value
        ? await chatStore.updateServerRoles(
            serverSettingsForm.value.roles.map((role) => ({
              id: role.id,
              name: role.name,
              // A role without a color only looks gray in the form.
              color: role.color === DEFAULT_ROLE_COLOR && !chatStore.getServerRoleColor(role.key) ? null : role.color || null,
              permissions: role.permissions
            }))
          )
        : 0

      if (wantsGeneralSave || wantsStorageSave) {
        chatStore.updateServerSettings(
          chatStore.server.id,
          serverSettingsForm.value.title,
          serverSettingsForm.value.rulesChannelId || null,
          serverSettingsForm.value.welcomeChannelId || null,
          nextStoragePayload,
          {
            iconDataUrl: serverIconDataUrl.value,
            removeIcon: removeServerIcon.value
          }
        )
      }

      serverSettingsForm.value.storage.accessKey = ''
      serverSettingsForm.value.storage.secretKey = ''

      if (updatedRoleCount > 0 || roleReorderUpdates.length > 0) {
        serverSettingsSaveMessage.value = wantsGeneralSave || wantsStorageSave ? 'Saving settings and roles...' : 'Saving roles...'
      } else if (wantsGeneralSave || wantsStorageSave) {
        serverSettingsSaveMessage.value = 'Saving settings...'
      } else {
        serverSettingsSaveMessage.value = 'No changes to save.'
      }
    } catch (error) {
      serverSettingsSaveError.value = error instanceof Error ? error.message : 'Failed to prepare role changes'
      serverSettingsSaveMessage.value = null
      resetServerSettingsStorageLock()
    }
  }

  const handleServerIconSelected = async (file: File) => {
    if (!canManageServerSettings.value) return

    serverIconError.value = null

    if (!file.type.startsWith('image/')) {
      serverIconError.value = 'Please select an image file (PNG, JPG, WEBP, etc.).'
      return
    }

    const selectionToken = ++serverIconSelectionToken
    let result = ''
    try {
      result = await imageBlobToDataUrl(file, { maxSide: 256 })
    } catch (_error) {
      if (selectionToken === serverIconSelectionToken) {
        serverIconError.value = 'Failed to read image. Please try again.'
      }
      return
    }

    if (selectionToken !== serverIconSelectionToken) {
      return
    }

    if (!result.startsWith('data:image/')) {
      serverIconError.value = 'Failed to read image. Please try another file.'
      return
    }

    serverIconDataUrl.value = result
    serverIconPreviewUrl.value = result
    removeServerIcon.value = false
  }

  const handleRemoveServerIcon = () => {
    if (!canManageServerSettings.value) return

    serverIconSelectionToken += 1
    serverIconError.value = null
    serverIconDataUrl.value = null
    serverIconPreviewUrl.value = null
    removeServerIcon.value = true
  }

  watch(
    () => chatStore.serverRoles,
    (nextRoles, previousRoles) => {
      const previousSignature = JSON.stringify(
        (previousRoles || []).map((role) => ({
          id: role.id,
          name: role.name,
          color: role.color,
          permissions: role.permissions,
          position: role.position,
          updatedAt: role.updatedAt
        }))
      )
      const nextSignature = JSON.stringify(
        (nextRoles || []).map((role) => ({
          id: role.id,
          name: role.name,
          color: role.color,
          permissions: role.permissions,
          position: role.position,
          updatedAt: role.updatedAt
        }))
      )

      if (previousSignature === nextSignature) {
        return
      }

      populateServerRoleSettingsForm()
    },
    { deep: false }
  )

  watch(
    () => chatStore.serverStorageSettings,
    (storageSettings) => {
      populateServerSettingsStorageForm()

      if (storageSettings.migration.status === 'running') {
        serverSettingsStorageSavePending.value = false
        serverSettingsStorageMigrationLock.value = true
        return
      }

      if (serverSettingsStorageMigrationLock.value) {
        serverSettingsStorageMigrationLock.value = false
      }
    },
    { deep: true }
  )

  watch(
    () => [
      serverSettingsForm.value.storage.storageType,
      serverSettingsForm.value.storage.provider,
      serverSettingsForm.value.storage.providerUrl,
      serverSettingsForm.value.storage.endpoint,
      serverSettingsForm.value.storage.region,
      serverSettingsForm.value.storage.bucket,
      serverSettingsForm.value.storage.accessKey,
      serverSettingsForm.value.storage.secretKey,
      serverSettingsForm.value.storage.prefix
    ],
    () => {
      if (s3ConnectionTestState.value !== 'success') {
        return
      }

      if (s3LastSuccessfulFingerprint.value !== getCurrentStorageFingerprint()) {
        s3ConnectionTestState.value = 'idle'
        s3ConnectionTestMessage.value = 'Storage inputs changed. Test connection again before saving.'
      }
    }
  )

  const handleServerMessage = (message: any) => {
    if (message.type === 'server_role_created' || message.type === 'server_role_updated' || message.type === 'server_role_deleted' || message.type === 'server_roles_reordered') {
      serverSettingsSaveError.value = null
      if (!serverSettingsSaveMessage.value || serverSettingsSaveMessage.value === 'Creating role...' || serverSettingsSaveMessage.value === 'Deleting role...') {
        serverSettingsSaveMessage.value = 'Roles saved.'
      }
      return
    }

    if (message.type === 'server_settings_updated' || message.type === 'SERVER_UPDATED') {
      serverSettingsSaveMessage.value = 'Settings saved.'
      serverSettingsSaveError.value = null
      serverSettingsStorageSavePending.value = false
      return
    }

    if (message.type === 'error') {
      serverSettingsSaveError.value = message.payload?.message || 'Failed to save settings'
      serverSettingsSaveMessage.value = null

      if (serverSettingsStorageSavePending.value) {
        resetServerSettingsStorageLock()
      }
    }
  }

  if (canManageStorageSettings.value) {
    chatStore.requestServerStorageSettings()
  }
  chatStore.requestServerRoles()
  serverSettingsForm.value.title = chatStore.server?.title || chatStore.server?.name || ''
  serverSettingsForm.value.rulesChannelId = chatStore.server?.rulesChannelId || ''
  serverSettingsForm.value.welcomeChannelId = chatStore.server?.welcomeChannelId || ''
  populateServerRoleSettingsForm()
  populateServerSettingsStorageForm()
  serverIconPreviewUrl.value = chatStore.resolveServerIconUrl(chatStore.server?.iconPath || null)

  onMounted(() => chatStore.addMessageListener(handleServerMessage))
  onUnmounted(() => {
    serverIconSelectionToken += 1
    chatStore.removeMessageListener(handleServerMessage)
  })

  return {
    form: serverSettingsForm,
    canManageServerSettings,
    canManageStorageSettings,
    canManageRoles,
    hasUnsavedChanges: hasServerSettingsChanges,
    saveDisabled: serverSettingsSaveDisabled,
    saveLabel: serverSettingsSaveButtonLabel,
    saveMessage: serverSettingsSaveMessage,
    saveError: serverSettingsSaveError,
    save: saveServerSettings,
    storageLocked: isServerSettingsStorageLocked,
    s3TestState: s3ConnectionTestState,
    s3TestMessage: s3ConnectionTestMessage,
    testStorage: handleTestStorageConnection,
    iconPreviewUrl: serverIconPreviewUrl,
    iconError: serverIconError,
    selectIcon: handleServerIconSelected,
    removeIcon: handleRemoveServerIcon,
    createRole: handleCreateServerRole,
    deleteRole: handleDeleteServerRole,
    moveRole: handleMoveServerRole
  }
}

export type ServerSettingsForm = ReturnType<typeof createServerSettingsForm>
const key: InjectionKey<ServerSettingsForm> = Symbol('server settings')

export const provideServerSettingsForm = () => {
  const form = createServerSettingsForm()
  provide(key, form)
  return form
}

export const useServerSettingsForm = () => inject(key)!
