import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { createPinia, defineStore, disposePinia, setActivePinia } from 'pinia'
import { effectScope, reactive, ref } from 'vue'

let server
let useDriveStore
let getGpsSpeed
let getDriveMapCoordinates
let searchDriveDestinations
let getDriveRoute
let setDriveDestination
let rankDriveParticipants
let pickDriveColor
let getRouteHeading
let DRIVE_SELF_COLOR
let DRIVE_DRIVER_COLORS
let usePhoneLayout
let getDriveCameraCaptureConstraints
let getDriveCameraProducerOptions
let getVoiceCameraCaptureConstraints
let getVoiceCameraProducerOptions
let applyVoiceCameraTrackPreference
let CAMERA_STREAM_FPS_OPTIONS
let CAMERA_STREAM_RESOLUTION_OPTIONS
let useDriveCameraShare
let useTrackRecording
let normalizeCameraRotation
let hasConfiguredCameraRotation
let markCameraRotationConfigured
let getScreenOrientation
let trackRecordingQueue
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom' })
  ;({ useDriveStore, getGpsSpeed } = await server.ssrLoadModule('/src/stores/drive.ts'))
  ;({ getDriveMapCoordinates, searchDriveDestinations, getDriveRoute, setDriveDestination, rankDriveParticipants, pickDriveColor, getRouteHeading, DRIVE_SELF_COLOR, DRIVE_DRIVER_COLORS } = await server.ssrLoadModule('/src/utils/driveNavigation.ts'))
  ;({ getDriveCameraCaptureConstraints, getDriveCameraProducerOptions, getVoiceCameraCaptureConstraints, getVoiceCameraProducerOptions, applyVoiceCameraTrackPreference, CAMERA_STREAM_FPS_OPTIONS, CAMERA_STREAM_RESOLUTION_OPTIONS } = await server.ssrLoadModule('/src/utils/driveCamera.ts'))
  ;({ normalizeCameraRotation, hasConfiguredCameraRotation, markCameraRotationConfigured, getScreenOrientation } = await server.ssrLoadModule('/src/utils/cameraOrientation.ts'))
  ;({ useDriveCameraShare } = await server.ssrLoadModule('/src/composables/useDriveCameraShare.ts'))
  ;({ useTrackRecording } = await server.ssrLoadModule('/src/composables/useTrackRecording.ts'))
  ;({ usePhoneLayout } = await server.ssrLoadModule('/src/composables/usePhoneLayout.ts'))
  trackRecordingQueue = await server.ssrLoadModule('/src/utils/trackRecordingQueue.ts')
})
after(async () => server?.close())

function setup(context, { secure = true } = {}) {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const watches = []
  const cleared = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { geolocation: {
      watchPosition(success, error, options) {
        watches.push({ success, error, options })
        return watches.length
      },
      clearWatch(id) { cleared.push(id) }
    } }
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { isSecureContext: secure } })
  const pinia = createPinia()
  setActivePinia(pinia)
  const sent = []
  const listeners = new Set()
  const chat = defineStore('chat', () => ({
    channels: ref([{ id: 'trip', type: 'drive' }, { id: 'voice', type: 'voice' }]),
    currentUser: ref({ id: 'me' }),
    activeConnectionId: ref('guild'),
    isConnected: ref(true),
    activeMainPanel: ref({ type: 'voice', channelId: 'trip' }),
    send: (type, payload) => sent.push({ type, payload }),
    addMessageListener: (listener) => listeners.add(listener),
    removeMessageListener: (listener) => listeners.delete(listener)
  }))()
  const webrtc = defineStore('webrtc', () => ({ activeVoiceChannelId: ref('trip') }))()
  const drive = useDriveStore()
  const emit = (type, payload = {}) => {
    for (const listener of listeners) listener({ type, payload: { channel_id: 'trip', ...payload } })
  }
  context.after(() => {
    disposePinia(pinia)
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else delete globalThis.window
  })
  return { chat, webrtc, drive, emit, sent, watches, cleared }
}

function installLocalStorage() {
  const store = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)) },
      removeItem: (key) => { store.delete(key) },
      clear: () => { store.clear() }
    }
  })
  return {
    store,
    restore: () => {
      if (original) Object.defineProperty(globalThis, 'localStorage', original)
      else delete globalThis.localStorage
    }
  }
}

test('GPS starts only after drive admission and keeps running when navigating away', (context) => {
  const { drive, emit, chat, watches } = setup(context)
  assert.equal(watches.length, 0)
  emit('voice_channel_joined')
  assert.equal(drive.isSharing, true)
  assert.equal(watches.length, 1)
  assert.equal(watches[0].options.enableHighAccuracy, true)
  chat.activeMainPanel = { type: 'text', channelId: 'chat' }
  assert.equal(drive.isSharing, true)
})

test('GPS sends latest coordinates with throttling and clears sharing on demand', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 })
  const { drive, emit, watches, sent, cleared } = setup(context)
  emit('voice_channel_joined')
  watches[0].success({ coords: { latitude: 10, longitude: 20, accuracy: 5 } })
  watches[0].success({ coords: { latitude: 11, longitude: 21, accuracy: 6 } })
  watches[0].success({ coords: { latitude: 12, longitude: 22, accuracy: 7 } })
  assert.equal(sent.length, 1)
  context.mock.timers.tick(1000)
  assert.deepEqual(sent[1].payload.location, { latitude: 12, longitude: 22, accuracy: 7, speed: null })
  emit('drive_location_updated', { user_id: 'me', location: { latitude: 12, longitude: 22, accuracy: 7, updated_at: 12000 } })
  drive.stopSharing()
  assert.equal(drive.isSharing, false)
  assert.equal(drive.locations.has('me'), false)
  assert.deepEqual(cleared, [1])
  assert.equal(sent.at(-1).payload.location, null)
  const count = sent.length
  watches[0].success({ coords: { latitude: 13, longitude: 23, accuracy: 7 } })
  context.mock.timers.tick(2000)
  assert.equal(sent.length, count)
})

test('snapshots, updates and departures only affect the active drive call', (context) => {
  const { drive, emit } = setup(context)
  emit('voice_channel_joined')
  emit('drive_locations', { locations: [{ user_id: 'other', latitude: 1, longitude: 2, accuracy: 3, updated_at: 4 }] })
  assert.equal(drive.locations.size, 1)
  emit('drive_location_updated', { channel_id: 'elsewhere', user_id: 'outsider', location: { latitude: 5, longitude: 6 } })
  assert.equal(drive.locations.size, 1)
  emit('user_left_voice', { user_id: 'other' })
  assert.equal(drive.locations.size, 0)
})

test('leaving or disconnecting clears the GPS watcher and retained locations', (context) => {
  const { drive, emit, webrtc, chat, watches, cleared } = setup(context)
  emit('voice_channel_joined')
  webrtc.activeVoiceChannelId = 'voice'
  assert.equal(drive.isSharing, false)
  assert.equal(drive.joinedChannelId, null)
  assert.deepEqual(cleared, [1])
  webrtc.activeVoiceChannelId = 'trip'
  emit('voice_channel_joined')
  assert.equal(watches.length, 2)
  chat.isConnected = false
  assert.equal(drive.locations.size, 0)
  assert.equal(drive.isSharing, false)
  assert.deepEqual(cleared, [1, 2])
})

test('permission denial clears sharing and allows a deliberate retry', (context) => {
  const { drive, emit, watches, sent } = setup(context)
  emit('voice_channel_joined')
  watches[0].error({ code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 })
  assert.equal(drive.isSharing, false)
  assert.match(drive.locationError, /permission was denied/)
  drive.startSharing()
  assert.equal(watches.length, 2)
  assert.equal(drive.locationError, null)
  const count = sent.length
  watches[0].success({ coords: { latitude: 1, longitude: 2, accuracy: 3 } })
  assert.equal(sent.length, count)
})

test('ordinary voice calls never request GPS', (context) => {
  const { drive, emit, webrtc, watches } = setup(context)
  webrtc.activeVoiceChannelId = 'voice'
  emit('voice_channel_joined', { channel_id: 'voice' })
  drive.startSharing()
  assert.equal(watches.length, 0)
  assert.equal(drive.joinedChannelId, null)
})

test('reconnects and new calls preserve GPS opt-out until explicit restart', (context) => {
  const { drive, emit, webrtc, chat, watches } = setup(context)
  emit('voice_channel_joined')
  drive.stopSharing()
  chat.isConnected = false
  webrtc.activeVoiceChannelId = null
  chat.isConnected = true
  webrtc.activeVoiceChannelId = 'trip'
  emit('voice_channel_joined')
  assert.equal(drive.isSharing, false)
  assert.equal(watches.length, 1)
  webrtc.activeVoiceChannelId = null
  webrtc.activeVoiceChannelId = 'trip'
  emit('voice_channel_joined')
  assert.equal(drive.isSharing, false)
  drive.startSharing()
  assert.equal(drive.isSharing, true)
  assert.equal(watches.length, 2)
})

test('insecure clients can still join voice without requesting GPS', (context) => {
  const { drive, emit, watches } = setup(context, { secure: false })
  emit('voice_channel_joined')
  assert.equal(drive.joinedChannelId, 'trip')
  assert.equal(drive.isSharing, false)
  assert.equal(watches.length, 0)
  assert.match(drive.locationError, /HTTPS/)
})

const fix = (timestamp, latitude, longitude, speed = null, accuracy = 3) => ({
  timestamp, coords: { latitude, longitude, speed, accuracy }
})

test('speed uses native GPS values or accurate timed positions without stationary jitter', () => {
  assert.equal(getGpsSpeed(fix(1000, 0, 0, 12), null), 12)
  assert.equal(getGpsSpeed(fix(1000, 0, 0, 0), null), 0)
  assert.equal(getGpsSpeed(fix(1000, 0, 0, -1), null), null)
  assert.equal(getGpsSpeed(fix(1000, 0, 0, Infinity), null), null)
  const previous = fix(1000, 0, 0)
  assert.ok(Math.abs(getGpsSpeed(fix(3000, 0, 0.0002), previous) - 11.1195) < 0.01)
  assert.equal(getGpsSpeed(fix(3000, 0, 0.00001), previous), 0)
  assert.equal(getGpsSpeed(fix(2000, 0, 0.0002), previous), null)
  assert.equal(getGpsSpeed(fix(20000, 0, 0.0002), previous), null)
  assert.equal(getGpsSpeed(fix(3000, 0, 0.0002, null, 100), previous), null)
  assert.equal(getGpsSpeed(fix(3000, 0, 1), previous), null)
  assert.ok(Math.abs(getGpsSpeed(fix(3000, 0, -179.9999), fix(1000, 0, 179.9999)) - 11.1195) < 0.01)
})

test('GPS watches fresh fixes and publishes estimated speed when native speed is absent', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 })
  const { emit, watches, sent } = setup(context)
  emit('voice_channel_joined')
  assert.equal(watches[0].options.maximumAge, 0)
  watches[0].success(fix(10000, 0, 0))
  assert.equal(sent[0].payload.location.speed, null)
  context.mock.timers.tick(1000)
  watches[0].success(fix(11000, 0, 0.0001))
  context.mock.timers.tick(1000)
  watches[0].success(fix(12000, 0, 0.0002))
  assert.ok(Math.abs(sent.at(-1).payload.location.speed - 11.1195) < 0.01)
  context.mock.timers.tick(1000)
  watches[0].success(fix(13000, 0, 0.0003, 15))
  assert.equal(sent.at(-1).payload.location.speed, 15)
})

test('participant speed labels respect GPS sharing, channel boundaries and stale readings', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 100000 })
  const { drive, emit } = setup(context)
  emit('voice_channel_joined')
  assert.equal(drive.getSpeedLabel('me', 'trip'), '-- km/h')
  assert.equal(drive.getSpeedLabel('other', 'trip'), null)
  emit('drive_location_updated', { user_id: 'other', location: { latitude: 0, longitude: 0, accuracy: 3, speed: 10, updated_at: 500000 } })
  assert.equal(drive.getSpeedLabel('other', 'trip'), '36 km/h')
  assert.equal(drive.getSpeedLabel('other', 'elsewhere'), null)
  context.mock.timers.tick(15000)
  assert.equal(drive.getSpeedLabel('other', 'trip'), '-- km/h')
  emit('drive_locations', { generated_at: 500000, locations: [{ user_id: 'other', latitude: 0, longitude: 0, accuracy: 3, speed: 10, updated_at: 480000 }] })
  assert.equal(drive.getSpeedLabel('other', 'trip'), '-- km/h')
  emit('drive_location_updated', { user_id: 'other', location: null })
  assert.equal(drive.getSpeedLabel('other', 'trip'), null)
  drive.stopSharing()
  assert.equal(drive.getSpeedLabel('me', 'trip'), null)
})

test('map bounds always include the destination, even without drivers or after GPS updates', () => {
  const destination = { latitude: 52.51627, longitude: 13.3777 }
  const targetOnly = getDriveMapCoordinates([], destination)
  assert.equal(targetOnly.length, 1)
  assert.equal(targetOnly[0][0], destination.latitude)
  assert.ok(Math.abs(targetOnly[0][1] - destination.longitude) < 0.00001)
  const drivers = [{ latitude: 50, longitude: 5 }, { latitude: 51, longitude: 9 }]
  const coordinates = getDriveMapCoordinates(drivers, destination)
  assert.equal(coordinates.length, 3)
  assert.equal(coordinates.at(-1)[0], destination.latitude)
  assert.ok(Math.abs((coordinates.at(-1)[1] % 360) - destination.longitude) < 0.00001)
  const moved = getDriveMapCoordinates([{ latitude: 49, longitude: 4 }], destination)
  assert.equal(moved.length, 2)
  assert.equal(moved.at(-1)[0], destination.latitude)
  assert.equal(getDriveMapCoordinates(drivers, null).length, 2)
  assert.deepEqual(getDriveMapCoordinates([], null), [])
})

test('driver lines and destination bounds use the same short date-line crossing', () => {
  const coordinates = getDriveMapCoordinates([{ latitude: 10, longitude: -179.8 }, { latitude: 11, longitude: 179.8 }], { latitude: 12, longitude: 179.9 })
  const longitudes = coordinates.map((point) => point[1])
  assert.ok(Math.max(...longitudes) - Math.min(...longitudes) < 0.5)
  assert.equal(coordinates.at(-1)[0], 12)
})

function navigationTransport() {
  const listeners = new Set()
  const sent = []
  const transport = reactive({
    isConnected: true, activeConnectionId: 'guild', currentUser: { id: 'me' },
    addMessageListener: (listener) => listeners.add(listener),
    removeMessageListener: (listener) => listeners.delete(listener),
    send: (type, payload) => sent.push({ type, payload })
  })
  const reply = (type, payload) => { for (const listener of [...listeners]) listener({ type, payload }) }
  return { transport, listeners, sent, reply }
}

test('address search uses the guild socket, matches concurrent replies, and never contacts Photon from the client', async (context) => {
  const directFetch = context.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected direct upstream request') })
  const { transport, listeners, sent, reply } = navigationTransport()
  const first = searchDriveDestinations(transport, 'trip', '  Berlin Gate  ', new AbortController().signal)
  const second = searchDriveDestinations(transport, 'trip', 'Munich', new AbortController().signal)
  assert.equal(listeners.size, 2)
  assert.deepEqual(Object.keys(sent[0].payload).sort(), ['channel_id', 'query', 'request_id'])
  assert.equal(sent[0].type, 'drive_search_destinations')
  assert.equal(sent[0].payload.query, 'Berlin Gate')
  assert.notEqual(sent[0].payload.request_id, sent[1].payload.request_id)
  reply('drive_destinations', { ...sent[0].payload, channel_id: 'elsewhere', destinations: [] })
  assert.equal(listeners.size, 2)
  reply('drive_destinations', { ...sent[1].payload, destinations: [] })
  assert.deepEqual(await second, [])
  const destination = { latitude: 52.51627, longitude: 13.3777, label: 'Brandenburg Gate, Berlin' }
  reply('drive_destinations', { ...sent[0].payload, destinations: [destination] })
  assert.deepEqual(await first, [destination])
  assert.equal(listeners.size, 0)
  assert.equal(directFetch.mock.callCount(), 0)
})

test('address proxy handles invalid queries, malformed results and correlated upstream errors', async () => {
  const { transport, listeners, sent, reply } = navigationTransport()
  const search = (query) => searchDriveDestinations(transport, 'trip', query, new AbortController().signal)
  await assert.rejects(search('a'), /Enter an address/)
  await assert.rejects(search('x'.repeat(251)), /Enter an address/)
  assert.equal(sent.length, 0)
  const failed = search('Unavailable address')
  reply('drive_destinations', { ...sent.at(-1).payload, error: 'Address search unavailable.' })
  await assert.rejects(failed, /unavailable/)
  const malformed = search('Malformed address')
  reply('drive_destinations', { ...sent.at(-1).payload, destinations: [{ latitude: 200, longitude: 13, label: 'Invalid' }] })
  await assert.rejects(malformed, /invalid response/)
  const generic = search('Generic server error')
  reply('error', { request_id: sent.at(-1).payload.request_id, message: 'Permission denied' })
  await assert.rejects(generic, /Permission denied/)
  assert.equal(listeners.size, 0)
})

test('navigation cancels on abort, server switch, reauthentication, disconnect and timeout without accepting late replies', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { transport, listeners, sent, reply } = navigationTransport()
  const controller = new AbortController()
  const aborted = searchDriveDestinations(transport, 'trip', 'Cancelled address', controller.signal)
  const late = sent.at(-1).payload
  controller.abort()
  await assert.rejects(aborted, { name: 'AbortError' })
  reply('drive_destinations', { ...late, destinations: [] })
  assert.equal(listeners.size, 0)
  const switched = searchDriveDestinations(transport, 'trip', 'Other address', new AbortController().signal)
  transport.activeConnectionId = 'other-guild'
  await assert.rejects(switched, /connection changed/)
  const reauthenticated = searchDriveDestinations(transport, 'trip', 'Reauthenticated address', new AbortController().signal)
  reply('authenticated', { user: { id: 'me' } })
  await assert.rejects(reauthenticated, /authentication changed/)
  const disconnected = searchDriveDestinations(transport, 'trip', 'Third address', new AbortController().signal)
  transport.isConnected = false
  await assert.rejects(disconnected, /connection changed/)
  await assert.rejects(searchDriveDestinations(transport, 'trip', 'Offline address', new AbortController().signal), /Connect to the guild/)
  transport.isConnected = true
  const timeout = searchDriveDestinations(transport, 'trip', 'Timeout address', new AbortController().signal)
  context.mock.timers.tick(20000)
  await assert.rejects(timeout, /timed out/)
  assert.equal(listeners.size, 0)
})

test('street routing submits only driver identity and target and validates road geometry', async () => {
  const { transport, listeners, sent, reply } = navigationTransport()
  const destination = { latitude: 52.52, longitude: 13.4 }
  const route = {
    coordinates: [[13.39, 52.51], [13.395, 52.515], [13.4, 52.52]], distance_m: 1500, duration_s: 120,
    origin: { latitude: 52.51, longitude: 13.39 }, destination, provider: 'osrm', updated_at: 100000
  }
  const request = getDriveRoute(transport, 'trip', 'driver', destination, new AbortController().signal)
  assert.equal(sent.at(-1).type, 'drive_get_route')
  assert.deepEqual(Object.keys(sent.at(-1).payload).sort(), ['channel_id', 'destination', 'request_id', 'user_id'])
  reply('drive_route', { ...sent.at(-1).payload, route })
  assert.deepEqual(await request, route)
  for (const invalid of [{ ...route, coordinates: [[13, 52], [200, 52]] }, { ...route, duration_s: Infinity }, { ...route, updated_at: undefined }, { ...route, destination: { latitude: 0, longitude: 0 } }]) {
    const bad = getDriveRoute(transport, 'trip', 'driver', destination, new AbortController().signal)
    reply('drive_route', { ...sent.at(-1).payload, route: invalid })
    await assert.rejects(bad, /invalid street route/)
  }
  assert.equal(listeners.size, 0)
})

test('automatic bounds include road detours as well as drivers and the destination', () => {
  const drivers = [{ latitude: 50, longitude: 8 }]
  const destination = { latitude: 51, longitude: 9 }
  const street = [{ latitude: 50, longitude: 8 }, { latitude: 54, longitude: 12 }, { latitude: 51, longitude: 9 }]
  const coordinates = getDriveMapCoordinates(drivers, destination, street)
  assert.equal(coordinates.length, 5)
  assert.equal(coordinates[1][0], destination.latitude)
  assert.equal(Math.max(...coordinates.map((point) => point[0])), 54)
})

test('street route heading follows the next waypoint instead of the raw GPS compass', () => {
  const angleError = (a, b) => Math.abs(((a - b + 540) % 360) - 180)
  const north = [[13.4, 52.5], [13.4, 52.5002], [13.4, 52.5004]]
  assert.ok(angleError(getRouteHeading({ latitude: 52.5, longitude: 13.4 }, north, 20), 0) < 1)
  const east = [[13.4, 52.5], [13.4002, 52.5], [13.4004, 52.5]]
  assert.ok(angleError(getRouteHeading({ latitude: 52.5, longitude: 13.4 }, east, 20), 90) < 1)
  const corner = [[13.4, 52.5], [13.4, 52.5002], [13.4002, 52.5002], [13.4004, 52.5002]]
  assert.ok(angleError(getRouteHeading({ latitude: 52.5002, longitude: 13.4 }, corner, 20), 90) < 5)
  // Projecting onto the route absorbs GPS jitter that would otherwise flip the compass.
  const jittered = getRouteHeading({ latitude: 52.50005, longitude: 13.40001 }, north, 30)
  assert.ok(angleError(jittered, 0) < 5)
  assert.equal(getRouteHeading({ latitude: 52.5, longitude: 13.4 }, [[13.4, 52.5]], 20), null)
  assert.equal(getRouteHeading({ latitude: NaN, longitude: 13.4 }, north, 20), null)
  assert.equal(getRouteHeading({ latitude: 52.5, longitude: 13.4 }, null, 20), null)
  assert.equal(getRouteHeading({ latitude: 53, longitude: 13.4 }, north, 20), null)
})

test('shared targets survive panel navigation but reset on disconnect until a fresh room snapshot', (context) => {
  const { drive, chat, emit } = setup(context)
  const destination = { latitude: 52, longitude: 13, label: 'Target' }
  emit('voice_channel_joined')
  emit('drive_locations', { locations: [], destination })
  chat.activeMainPanel = { type: 'text', channelId: 'chat' }
  assert.deepEqual(drive.destinations.get('guild:trip'), destination)
  chat.isConnected = false
  assert.equal(drive.destinations.size, 0)
  chat.isConnected = true
  emit('voice_channel_joined')
  emit('drive_locations', { locations: [], destination: null })
  assert.equal(drive.destinations.size, 0)
})

test('room destination updates are authoritative, room-scoped and cleared on leaving', (context) => {
  const { drive, emit, webrtc } = setup(context)
  emit('voice_channel_joined')
  const first = { latitude: 52, longitude: 13, label: 'Shared target' }
  emit('drive_destination_set', { destination: first })
  assert.equal(drive.destinations.size, 0)
  emit('drive_destination_updated', { destination: first })
  assert.deepEqual(drive.destinations.get('guild:trip'), first)
  emit('drive_destination_updated', { channel_id: 'other-room', destination: null })
  assert.deepEqual(drive.destinations.get('guild:trip'), first)
  emit('drive_destination_updated', { destination: { ...first, longitude: 200 } })
  assert.deepEqual(drive.destinations.get('guild:trip'), first)
  emit('drive_destination_updated', { destination: null })
  assert.equal(drive.destinations.size, 0)
  emit('drive_destination_updated', { destination: first })
  webrtc.activeVoiceChannelId = null
  assert.equal(drive.destinations.size, 0)
})

test('setting and clearing a shared destination require private correlated acknowledgements', async () => {
  const { transport, listeners, sent, reply } = navigationTransport()
  const destination = { latitude: 52, longitude: 13, label: 'Shared target' }
  const set = setDriveDestination(transport, 'trip', destination, new AbortController().signal)
  assert.equal(sent.at(-1).type, 'drive_set_destination')
  reply('drive_destination_updated', { channel_id: 'trip', destination })
  assert.equal(listeners.size, 1)
  reply('drive_destination_set', { ...sent.at(-1).payload, destination })
  assert.deepEqual(await set, destination)
  const clear = setDriveDestination(transport, 'trip', null, new AbortController().signal)
  assert.equal(sent.at(-1).payload.destination, null)
  reply('drive_destination_set', { ...sent.at(-1).payload, destination: null })
  assert.equal(await clear, null)
  const denied = setDriveDestination(transport, 'trip', destination, new AbortController().signal)
  reply('drive_destination_set', { ...sent.at(-1).payload, error: 'Join the drive room first.' })
  await assert.rejects(denied, /Join the drive room/)
  await assert.rejects(setDriveDestination(transport, 'trip', { ...destination, latitude: 100 }, new AbortController().signal), /valid room destination/)
  assert.equal(listeners.size, 0)
})

test('driver chips rank and sort closest first, leaving unknown GPS unranked at the end', () => {
  const participants = ['far', 'unknown', 'near', 'middle'].map((id) => ({ id, username: id }))
  const locations = new Map([['far', { latitude: 0, longitude: 0.3 }], ['near', { latitude: 0, longitude: 0.1 }], ['middle', { latitude: 0, longitude: 0.2 }]])
  const entries = rankDriveParticipants(participants, locations, { latitude: 0, longitude: 0 })
  assert.deepEqual(entries.map((entry) => [entry.participant.id, entry.rank]), [['near', 1], ['middle', 2], ['far', 3], ['unknown', null]])
  assert.ok(entries[0].distance_m < entries[1].distance_m)
  assert.deepEqual(participants.map((participant) => participant.id), ['far', 'unknown', 'near', 'middle'])
  locations.set('far', { latitude: 0, longitude: 0.01 })
  assert.equal(rankDriveParticipants(participants, locations, { latitude: 0, longitude: 0 })[0].participant.id, 'far')
  assert.equal(rankDriveParticipants(participants, locations, { latitude: 0, longitude: 0.2 })[0].participant.id, 'middle')
})

test('disabled destinations restore original chip order; equal GPS positions break ties deterministically', () => {
  const participants = ['b', 'a', 'invalid'].map((id) => ({ id }))
  const locations = new Map([['a', { latitude: 0, longitude: -179.9 }], ['b', { latitude: 0, longitude: -179.9 }], ['invalid', { latitude: NaN, longitude: 0 }]])
  const entries = rankDriveParticipants(participants, locations, { latitude: 0, longitude: 179.9 })
  assert.deepEqual(entries.map((entry) => [entry.participant.id, entry.rank]), [['a', 1], ['b', 2], ['invalid', null]])
  assert.ok(entries[0].distance_m < 25000)
  assert.deepEqual(rankDriveParticipants(participants, locations, null).map((entry) => [entry.participant.id, entry.rank]), [['b', null], ['a', null], ['invalid', null]])
})

test('each driver gets a distinct color while the local driver keeps neon green', () => {
  assert.equal(pickDriveColor(new Set(), true), DRIVE_SELF_COLOR)
  assert.equal(pickDriveColor(new Set([DRIVE_SELF_COLOR]), false), DRIVE_DRIVER_COLORS[0])
  const used = new Set()
  const colors = DRIVE_DRIVER_COLORS.map(() => { const color = pickDriveColor(used, false); used.add(color); return color })
  assert.equal(new Set(colors).size, colors.length)
  assert.ok(!colors.includes(DRIVE_SELF_COLOR))
  const extras = Array.from({ length: 6 }, () => { const color = pickDriveColor(used, false); used.add(color); return color })
  assert.equal(new Set([...colors, ...extras]).size, colors.length + extras.length)
  assert.ok(extras.every((color) => /^hsl\(/.test(color)))
})

test('Drive camera capture prefers the rear camera and bounds the frame size without forcing an aspect ratio', () => {
  const constraints = getDriveCameraCaptureConstraints()
  assert.equal(constraints.audio, false)
  assert.deepEqual(constraints.video.facingMode, { ideal: 'environment' })
  assert.deepEqual(constraints.video.frameRate, { ideal: 20, max: 24 })
  // Only max caps: the browser's own orientation handling still decides the frame shape.
  assert.deepEqual(constraints.video.width, { max: 1280 })
  assert.deepEqual(constraints.video.height, { max: 1280 })
  assert.equal(constraints.video.width.exact, undefined)
  assert.equal(constraints.video.height.exact, undefined)
  assert.notEqual(getDriveCameraCaptureConstraints().video, constraints.video)

  const producerOptions = getDriveCameraProducerOptions()
  assert.deepEqual(producerOptions.encodings, [{ maxBitrate: 650_000, maxFramerate: 20 }])
  assert.equal(producerOptions.codecOptions.videoGoogleStartBitrate, 350)
})

test('camera rotation snaps to quarter turns and stays valid', () => {
  assert.equal(normalizeCameraRotation(0), 0)
  assert.equal(normalizeCameraRotation(90), 90)
  assert.equal(normalizeCameraRotation(180), 180)
  assert.equal(normalizeCameraRotation(270), 270)
  assert.equal(normalizeCameraRotation(360), 0)
  assert.equal(normalizeCameraRotation(-90), 270)
  assert.equal(normalizeCameraRotation(450), 90)
  assert.equal(normalizeCameraRotation(Number.NaN), 0)
})

test('drive recording queue persists clips in order and removes them', async () => {
  trackRecordingQueue.clearTrackRecordingMemoryFallback()
  const blob = new Blob(['clip'])
  await trackRecordingQueue.enqueueTrackRecording({ runId: 'r2', mimeType: 'video/webm', durationMs: 2000, size: 4, createdAt: 2000, blob })
  await trackRecordingQueue.enqueueTrackRecording({ runId: 'r1', mimeType: 'video/webm', durationMs: 1000, size: 4, createdAt: 1000, blob })
  const queued = await trackRecordingQueue.listTrackRecordings()
  assert.deepEqual(queued.map((entry) => entry.runId), ['r1', 'r2'])
  assert.equal(await trackRecordingQueue.countTrackRecordings(), 2)
  await trackRecordingQueue.removeTrackRecording('r1')
  assert.deepEqual((await trackRecordingQueue.listTrackRecordings()).map((entry) => entry.runId), ['r2'])
  assert.equal(await trackRecordingQueue.countTrackRecordings(), 1)
  trackRecordingQueue.clearTrackRecordingMemoryFallback()
})

function installFakeMediaRecorder(context) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder')
  class FakeMediaRecorder {
    static instances = []
    static isTypeSupported() { return true }
    constructor(stream, options) {
      this.stream = stream
      this.mimeType = (options && options.mimeType) || 'video/webm'
      this.state = 'inactive'
      this.ondataavailable = null
      this.onerror = null
      this.onstop = null
      FakeMediaRecorder.instances.push(this)
    }
    start() { this.state = 'recording' }
    stop() { if (this.state === 'recording') this.state = 'inactive' }
    // The browser emits a final dataavailable before onstop; tests drive that explicitly.
    finish(data = 'tail') {
      if (this.ondataavailable) this.ondataavailable({ data: new Blob([data]) })
      if (this.onstop) this.onstop()
    }
  }
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: FakeMediaRecorder })
  context.after(() => {
    if (original) Object.defineProperty(globalThis, 'MediaRecorder', original)
    else delete globalThis.MediaRecorder
  })
  return FakeMediaRecorder
}

function setupTrackRecording() {
  const listeners = new Set()
  const stored = []
  const videoTrack = { readyState: 'live' }
  const stream = { getVideoTracks: () => [videoTrack] }
  const scope = effectScope()
  let recording
  scope.run(() => {
    recording = useTrackRecording({
      getChannelId: () => 'trip',
      isJoined: () => true,
      getCameraStream: () => stream,
      getConnectionId: () => 'guild',
      send: () => {},
      addMessageListener: (listener) => listeners.add(listener),
      removeMessageListener: (listener) => listeners.delete(listener),
      storeRecording: (input) => { stored.push(input) }
    })
  })
  const emit = (type, payload = {}) => {
    for (const listener of listeners) listener({ type, payload: { channel_id: 'trip', ...payload } })
  }
  return { recording, stored, emit, scope }
}

test('track recording records overlapping runs concurrently on one camera stream', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'], now: 10_000 })
  const originalNow = Date.now
  let now = 10_000
  Date.now = () => now
  context.after(() => { Date.now = originalNow })
  const FakeMediaRecorder = installFakeMediaRecorder(context)
  const { recording, stored, emit, scope } = setupTrackRecording()
  context.after(() => scope.stop())

  emit('drive_recording_start', { run_id: 'r1', max_duration_ms: 60000 })
  assert.equal(recording.isRecording.value, true)
  assert.deepEqual(recording.recordingRunIds.value, ['r1'])
  assert.equal(FakeMediaRecorder.instances.length, 1)
  assert.equal(FakeMediaRecorder.instances[0].state, 'recording')

  // A second overlapping run starts its own recorder immediately on the same camera stream.
  emit('drive_recording_start', { run_id: 'r2', max_duration_ms: 60000 })
  assert.equal(FakeMediaRecorder.instances.length, 2)
  assert.equal(FakeMediaRecorder.instances[1].state, 'recording')
  assert.deepEqual(recording.recordingRunIds.value, ['r1', 'r2'])
  assert.equal(FakeMediaRecorder.instances[0].stream, FakeMediaRecorder.instances[1].stream)
  // A duplicate start for an already-recording run is ignored.
  emit('drive_recording_start', { run_id: 'r2', max_duration_ms: 60000 })
  assert.equal(FakeMediaRecorder.instances.length, 2)

  // Stopping r1 flushes only its clip; r2 keeps recording.
  now = 12_000
  context.mock.timers.tick(2000)
  emit('drive_recording_stop', { run_id: 'r1', reason: 'track_finished' })
  assert.equal(FakeMediaRecorder.instances[0].state, 'inactive')
  assert.equal(FakeMediaRecorder.instances[1].state, 'recording')
  FakeMediaRecorder.instances[0].finish()

  assert.equal(stored.length, 1)
  assert.equal(stored[0].runId, 'r1')
  assert.equal(stored[0].connectionId, 'guild')
  assert.deepEqual(recording.recordingRunIds.value, ['r2'])
  assert.equal(recording.isRecording.value, true)
})

test('a terminal run update stops only the matching recording', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'], now: 10_000 })
  const originalNow = Date.now
  let now = 10_000
  Date.now = () => now
  context.after(() => { Date.now = originalNow })
  const FakeMediaRecorder = installFakeMediaRecorder(context)
  const { recording, stored, emit, scope } = setupTrackRecording()
  context.after(() => scope.stop())

  emit('drive_recording_start', { run_id: 'r9', max_duration_ms: 60000 })
  const fake = FakeMediaRecorder.instances[0]
  now = 11_500
  context.mock.timers.tick(1500)

  // A finish for an unrelated run must not stop this recording.
  emit('drive_track_run_updated', { run: { id: 'other', status: 'finished', channel_id: 'trip' } })
  assert.equal(fake.state, 'recording')

  // The recorded run's authoritative terminal status stops it even without a stop message.
  emit('drive_track_run_updated', { run: { id: 'r9', status: 'finished', channel_id: 'trip' } })
  assert.equal(fake.state, 'inactive')
  fake.finish()
  assert.equal(stored.length, 1)
  assert.equal(stored[0].runId, 'r9')
  assert.equal(recording.isRecording.value, false)
})

test('a start that arrives before the camera stream is live is retried, not lost', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 })
  const FakeMediaRecorder = installFakeMediaRecorder(context)
  const listeners = new Set()
  let live = false
  const videoTrack = { get readyState() { return live ? 'live' : 'ended' } }
  const stream = { getVideoTracks: () => [videoTrack] }
  const scope = effectScope()
  let recording
  scope.run(() => {
    recording = useTrackRecording({
      getChannelId: () => 'trip',
      isJoined: () => true,
      getCameraStream: () => stream,
      getConnectionId: () => 'guild',
      send: () => {},
      addMessageListener: (listener) => listeners.add(listener),
      removeMessageListener: (listener) => listeners.delete(listener),
      storeRecording: () => {}
    })
  })
  context.after(() => scope.stop())
  const emit = (type, payload = {}) => {
    for (const listener of listeners) listener({ type, payload: { channel_id: 'trip', ...payload } })
  }

  emit('drive_recording_start', { run_id: 'r1' })
  assert.equal(FakeMediaRecorder.instances.length, 0)
  assert.equal(recording.isRecording.value, false)

  live = true
  context.mock.timers.tick(400)
  assert.equal(FakeMediaRecorder.instances.length, 1)
  assert.equal(recording.isRecording.value, true)
  assert.deepEqual(recording.recordingRunIds.value, ['r1'])
})

test('Drive camera publishes the camera source and releases its local track on stop', async (context) => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const storage = installLocalStorage()
  let stoppedTracks = 0
  let requestedConstraints
  const videoTrack = { contentHint: '', onended: null, readyState: 'live', stop: () => { stoppedTracks++ } }
  const stream = { getVideoTracks: () => [videoTrack], getTracks: () => [videoTrack] }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async (constraints) => { requestedConstraints = constraints; return stream } } }
  })
  context.after(() => {
    storage.restore()
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
  })

  let producerOptions
  const producer = {
    id: 'camera-producer',
    closed: false,
    close() { this.closed = true },
    on() {}
  }
  const transport = { produce: async (options) => { producerOptions = options; return producer } }
  const streams = new Map()
  const messages = []
  const cameraShare = useDriveCameraShare({
    getChannelId: () => 'drive',
    isDriveChannel: () => true,
    getSendTransport: () => transport,
    getDevice: () => ({ canProduce: () => true }),
    waitForSendTransport: async () => transport,
    getUserId: () => 'driver',
    setUserStream: (userId, userStream) => streams.set(userId, userStream),
    deleteUserStream: (userId) => streams.delete(userId),
    send: (type, payload) => messages.push({ type, payload })
  })

  await cameraShare.start()
  // The first run shows the orientation preview and does not publish until the user confirms.
  assert.equal(cameraShare.previewing.value, true)
  assert.equal(cameraShare.previewStream.value, stream)
  assert.equal(producerOptions, undefined)
  assert.equal(streams.has('driver'), false)

  cameraShare.rotate()
  assert.equal(cameraShare.rotation.value, 90)
  await cameraShare.confirmRotation()
  assert.equal(cameraShare.previewing.value, false)
  assert.equal(storage.store.get('roguecord.driveCameraRotationConfigured'), 'true')
  assert.equal(storage.store.get('roguecord.driveCameraRotation'), '90')

  assert.equal(videoTrack.contentHint, 'motion')
  assert.equal(requestedConstraints.video.facingMode.ideal, 'environment')
  assert.equal(producerOptions.track, videoTrack)
  assert.equal(producerOptions.appData.source, 'camera')
  assert.equal(streams.get('driver'), stream)
  assert.equal(cameraShare.producer.value, producer)

  cameraShare.stop()
  assert.equal(producer.closed, true)
  assert.equal(stoppedTracks, 1)
  assert.equal(streams.has('driver'), false)
  assert.deepEqual(messages, [{ type: 'close_producer', payload: { channel_id: 'drive', producer_id: 'camera-producer' } }])
})

test('Drive camera keeps its capture across a transport loss and resumes it', async (context) => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const storage = installLocalStorage()
  storage.store.set('roguecord.driveCameraRotationConfigured', 'true')
  let stoppedTracks = 0
  const videoTrack = { contentHint: '', onended: null, readyState: 'live', stop: () => { stoppedTracks++ } }
  const stream = { getVideoTracks: () => [videoTrack], getTracks: () => [videoTrack] }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => stream } }
  })
  context.after(() => {
    storage.restore()
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
  })

  const makeProducer = (id) => ({ id, closed: false, close() { this.closed = true }, on() {} })
  const produced = []
  let current = { produce: async (options) => { produced.push(options); return makeProducer('p1') } }
  const streams = new Map()
  const cameraShare = useDriveCameraShare({
    getChannelId: () => 'drive',
    isDriveChannel: () => true,
    getSendTransport: () => current,
    getDevice: () => ({ canProduce: () => true }),
    waitForSendTransport: async () => current,
    getUserId: () => 'driver',
    setUserStream: (userId, userStream) => streams.set(userId, userStream),
    deleteUserStream: (userId) => streams.delete(userId),
    send: () => {}
  })

  await cameraShare.start()
  assert.equal(cameraShare.producer.value.id, 'p1')

  // Transport loss closes the producer but keeps the local capture so recording is uninterrupted.
  cameraShare.detach()
  assert.equal(cameraShare.producer.value, null)
  assert.equal(cameraShare.detached.value, true)
  assert.equal(streams.get('driver'), stream)
  assert.equal(stoppedTracks, 0)

  // Reconnect: a new transport re-publishes the same capture.
  current = { produce: async (options) => { produced.push(options); return makeProducer('p2') } }
  assert.equal(await cameraShare.resume(), true)
  assert.equal(cameraShare.producer.value.id, 'p2')
  assert.equal(cameraShare.detached.value, false)
  assert.equal(produced.length, 2)
  assert.equal(produced[1].appData.source, 'camera')

  cameraShare.stop()
  assert.equal(stoppedTracks, 1)
  assert.equal(streams.has('driver'), false)
})

test('Camera presets use device limits rather than the current downscaled output', async () => {
  const { getCameraResolutionOptions } = await server.ssrLoadModule('/src/utils/driveCamera.ts')
  const values = track => getCameraResolutionOptions(track).map(option => option.value)
  assert.deepEqual(values({
    getCapabilities: () => ({ width: { max: 1920 }, height: { max: 1080 } }),
    getSettings: () => ({ width: 640, height: 360 })
  }), ['source', '1080p', '720p', '480p', '360p'])
  assert.deepEqual(values({ getSettings: () => ({ width: 720, height: 1280 }) }), ['source', '720p', '480p', '360p'])
  assert.deepEqual(values({}), ['source'])
})

test('Voice camera uses high-quality constraints and adaptive producer bitrates for all typical options', () => {
  const sourceConstraints = getVoiceCameraCaptureConstraints({ fps: 30, resolution: 'source' })
  assert.equal(sourceConstraints.audio, false)
  assert.equal(sourceConstraints.video.facingMode.ideal, 'user')
  assert.equal(sourceConstraints.video.width.ideal, 3840)
  assert.equal(sourceConstraints.video.height.ideal, 2160)
  assert.equal(sourceConstraints.video.width.max, undefined)
  assert.equal(sourceConstraints.video.height.max, undefined)
  assert.equal(sourceConstraints.video.frameRate.ideal, 30)

  const p1080 = getVoiceCameraProducerOptions({ fps: 30, resolution: '1080p' })
  assert.equal(p1080.encodings[0].maxBitrate, 20_000_000)
  assert.equal(p1080.encodings[0].maxFramerate, 30)
  const p4k60 = getVoiceCameraProducerOptions({ fps: 60, resolution: '4k' })
  assert.equal(p4k60.encodings[0].maxBitrate, 50_000_000)
  const p4k30 = getVoiceCameraProducerOptions({ fps: 30, resolution: '4k' })
  assert.equal(p4k30.encodings[0].maxBitrate, 30_000_000)
  const p720 = getVoiceCameraProducerOptions({ fps: 30, resolution: '720p' })
  assert.equal(p720.encodings[0].maxBitrate, 8_000_000)
  const pSource = getVoiceCameraProducerOptions({ fps: 30, resolution: 'source' }, { width: 1920, height: 1080 })
  assert.equal(pSource.encodings[0].maxBitrate, 20_000_000)

  assert.deepEqual(CAMERA_STREAM_FPS_OPTIONS.map((option) => option.value), [15, 24, 30, 60])
  assert.deepEqual(
    CAMERA_STREAM_RESOLUTION_OPTIONS.map((option) => option.value),
    ['source', '4k', '1440p', '1080p', '720p', '480p', '360p']
  )
})

test('Voice camera live quality changes constrain the capture track with fallback support', async () => {
  const attempts = []
  let failResolution = true
  const track = {
    applyConstraints: async (constraints) => {
      attempts.push(constraints)
      if (failResolution && (constraints.width || constraints.height)) throw new Error('unsupported')
    },
    getSettings: () => ({ width: 1280, height: 720 }),
    getCapabilities: () => ({ width: { max: 1920 }, height: { max: 1080 } })
  }
  await applyVoiceCameraTrackPreference(track, { fps: 60, resolution: '1080p' })
  assert.equal(attempts.length, 4)
  assert.deepEqual(attempts[0].width, { ideal: 1920, max: 1920 })
  assert.deepEqual(attempts[0].height, { ideal: 1080, max: 1080 })
  assert.deepEqual(attempts[0].frameRate, { ideal: 60, max: 60 })
  assert.equal(attempts[3].width, undefined)
  assert.deepEqual(attempts[3].frameRate, { ideal: 60, max: 60 })

  failResolution = false
  attempts.length = 0
  await applyVoiceCameraTrackPreference(track, { fps: 30, resolution: 'source' })
  assert.equal(attempts.length, 1)
  assert.deepEqual(attempts[0].width, { ideal: 1920 })
  assert.deepEqual(attempts[0].height, { ideal: 1080 })
  assert.deepEqual(attempts[0].frameRate, { ideal: 30, max: 30 })
})

test('Camera share supports regular voice channels with voice capture settings', async (context) => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const storage = installLocalStorage()
  storage.store.set('roguecord.driveCameraRotationConfigured', 'true')
  let requestedConstraints = null
  let stoppedTracks = 0
  const appliedConstraints = []
  const videoTrack = {
    contentHint: '',
    onended: null,
    readyState: 'live',
    stop: () => { stoppedTracks++ },
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
    getCapabilities: () => ({ width: { max: 1920 }, height: { max: 1080 } }),
    applyConstraints: async (constraints) => { appliedConstraints.push(constraints) }
  }
  const stream = { getVideoTracks: () => [videoTrack], getTracks: () => [videoTrack] }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async (constraints) => { requestedConstraints = constraints; return stream } } }
  })
  context.after(() => {
    storage.restore()
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
  })

  const voiceConstraints = getVoiceCameraCaptureConstraints()
  const voiceOptions = getVoiceCameraProducerOptions({ fps: 30, resolution: '1080p' })
  let transportReady = false
  const produced = []
  const transport = { produce: async (options) => { produced.push(options); return { id: 'p1', closed: false, close() { this.closed = true }, on() {} } } }
  const streams = new Map()
  const cameraShare = useDriveCameraShare({
    getChannelId: () => 'voice',
    isDriveChannel: () => false,
    isChannelSupported: () => true,
    getCaptureConstraints: () => voiceConstraints,
    getProducerOptions: () => voiceOptions,
    getPipelineOptions: () => ({ frameRate: 30, maxOutputSide: 0, maxOutputShortSide: 1080 }),
    getSendTransport: () => transportReady ? transport : null,
    getDevice: () => ({ canProduce: () => true }),
    waitForSendTransport: async () => transportReady ? transport : null,
    getUserId: () => 'caller',
    setUserStream: (userId, userStream) => streams.set(userId, userStream),
    deleteUserStream: (userId) => streams.delete(userId),
    send: () => {}
  })

  navigator.mediaDevices.enumerateDevices = async () => [
    { kind: 'audioinput', label: 'Mic', deviceId: 'mic' },
    { kind: 'videoinput', label: 'Laptop', deviceId: 'built-in' },
    { kind: 'videoinput', label: 'USB', deviceId: 'usb' }
  ]
  const cancelled = cameraShare.start()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cameraShare.cameraChoices.value.length, 2)
  assert.equal(requestedConstraints, null)
  cameraShare.chooseCamera(null)
  await cancelled
  assert.equal(produced.length, 0)
  const selected = cameraShare.start()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cameraShare.cameraChoices.value.length, 2)
  transportReady = true
  cameraShare.chooseCamera('usb')
  await selected
  assert.deepEqual(requestedConstraints.video, { ...voiceConstraints.video, deviceId: { exact: 'usb' } })
  assert.equal(voiceConstraints.video.facingMode.ideal, 'user')
  assert.equal(voiceOptions.encodings[0].maxBitrate, 20_000_000)
  assert.equal(produced.length, 1)
  assert.equal(produced[0].appData.source, 'camera')
  assert.equal(produced[0].encodings[0].maxBitrate, 20_000_000)
  assert.equal(cameraShare.producer.value.id, 'p1')
  assert.ok(streams.has('caller'))
  assert.equal(cameraShare.stream.value, stream)

  await cameraShare.applyQuality({ fps: 60, resolution: '720p' })
  assert.ok(appliedConstraints.length >= 1)
  assert.deepEqual(appliedConstraints.at(-1).width, { ideal: 1280, max: 1280 })
  assert.deepEqual(appliedConstraints.at(-1).height, { ideal: 720, max: 720 })
  assert.deepEqual(appliedConstraints.at(-1).frameRate, { ideal: 60, max: 60 })

  cameraShare.stop()
  assert.equal(stoppedTracks, 1)
  assert.equal(streams.has('caller'), false)
})

test('Camera share stays drive-only when no generic channel support is provided', async () => {
  const cameraShare = useDriveCameraShare({
    getChannelId: () => 'voice',
    isDriveChannel: () => false,
    getSendTransport: () => null,
    getDevice: () => ({ canProduce: () => true }),
    waitForSendTransport: async () => null,
    getUserId: () => 'caller',
    setUserStream: () => {},
    deleteUserStream: () => {},
    send: () => {}
  })

  await cameraShare.start()
  assert.equal(cameraShare.producer.value, null)
  assert.equal(cameraShare.error.value, 'Camera sharing is available in Drive Together channels.')
})

test('Drive camera permission results arriving after leave are discarded', async (context) => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let resolveCapture
  let stoppedTracks = 0
  let produceCalls = 0
  const videoTrack = { contentHint: '', onended: null, stop: () => { stoppedTracks++ } }
  const stream = { getVideoTracks: () => [videoTrack], getTracks: () => [videoTrack] }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => new Promise((resolve) => { resolveCapture = resolve }) } }
  })
  context.after(() => {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
  })

  const transport = { produce: async () => { produceCalls++; return { id: 'stale-camera', close() {}, on() {} } } }
  const cameraShare = useDriveCameraShare({
    getChannelId: () => 'drive',
    isDriveChannel: () => true,
    getSendTransport: () => transport,
    getDevice: () => ({ canProduce: () => true }),
    waitForSendTransport: async () => transport,
    getUserId: () => 'driver',
    setUserStream: () => {},
    deleteUserStream: () => {},
    send: () => {}
  })

  const starting = cameraShare.start()
  await new Promise((resolve) => setTimeout(resolve, 0))
  cameraShare.cleanup(false)
  resolveCapture(stream)
  await starting

  assert.equal(produceCalls, 0)
  assert.equal(stoppedTracks, 1)
  assert.equal(cameraShare.starting.value, false)
})

test('phone layout follows modern and legacy media changes and cleans up on unmount', (context) => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let listener
  let removed = false
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { matchMedia: (query) => {
    assert.match(query, /pointer: coarse/)
    return { matches: true,
      addEventListener: (event, handler) => { assert.equal(event, 'change'); listener = handler },
      removeEventListener: (event, handler) => { assert.equal(event, 'change'); assert.equal(handler, listener); removed = true }
    }
  } } })
  const scope = effectScope()
  context.after(() => {
    scope.stop()
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else delete globalThis.window
  })
  const isPhone = scope.run(usePhoneLayout)
  assert.equal(isPhone.value, true)
  listener({ matches: false })
  assert.equal(isPhone.value, false)
  listener({ matches: true })
  assert.equal(isPhone.value, true)
  scope.stop()
  assert.equal(removed, true)
  removed = false
  window.matchMedia = () => ({ matches: false,
    addListener: (handler) => { listener = handler },
    removeListener: (handler) => { assert.equal(handler, listener); removed = true }
  })
  const legacyScope = effectScope()
  context.after(() => legacyScope.stop())
  const legacyPhone = legacyScope.run(usePhoneLayout)
  assert.equal(legacyPhone.value, false)
  listener({ matches: true })
  assert.equal(legacyPhone.value, true)
  legacyScope.stop()
  assert.equal(removed, true)
})

test('camera rotation is re-confirmed whenever the device orientation changes', () => {
  const storage = installLocalStorage()
  const originalScreen = Object.getOwnPropertyDescriptor(globalThis, 'screen')
  let orientationType = 'portrait-primary'
  Object.defineProperty(globalThis, 'screen', {
    configurable: true,
    value: { get orientation() { return { type: orientationType } } }
  })
  try {
    assert.equal(getScreenOrientation(), 'portrait')
    assert.equal(hasConfiguredCameraRotation(), false)

    markCameraRotationConfigured()
    assert.equal(hasConfiguredCameraRotation(), true)

    // Turning the phone sideways invalidates the rotation that was chosen in portrait.
    orientationType = 'landscape-primary'
    assert.equal(getScreenOrientation(), 'landscape')
    assert.equal(hasConfiguredCameraRotation(), false)

    markCameraRotationConfigured()
    assert.equal(hasConfiguredCameraRotation(), true)

    // A configuration saved before orientation tracking existed must not suppress the preview.
    storage.store.set('roguecord.driveCameraRotationConfigured', 'true')
    storage.store.delete('roguecord.driveCameraRotationOrientation')
    assert.equal(hasConfiguredCameraRotation(), false)
  } finally {
    storage.restore()
    if (originalScreen) Object.defineProperty(globalThis, 'screen', originalScreen)
    else delete globalThis.screen
  }
})

test('Drive camera shows the rotate preview when the saved orientation no longer matches', async (context) => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const originalScreen = Object.getOwnPropertyDescriptor(globalThis, 'screen')
  const storage = installLocalStorage()
  storage.store.set('roguecord.driveCameraRotationConfigured', 'true')
  storage.store.set('roguecord.driveCameraRotationOrientation', 'landscape')
  Object.defineProperty(globalThis, 'screen', {
    configurable: true,
    value: { orientation: { type: 'portrait-primary' } }
  })
  let produceCalls = 0
  const videoTrack = { contentHint: '', onended: null, readyState: 'live', stop() {} }
  const stream = { getVideoTracks: () => [videoTrack], getTracks: () => [videoTrack] }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => stream } }
  })
  context.after(() => {
    storage.restore()
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
    if (originalScreen) Object.defineProperty(globalThis, 'screen', originalScreen)
    else delete globalThis.screen
  })

  const transport = { produce: async () => { produceCalls++; return { id: 'p', close() {}, on() {} } } }
  const cameraShare = useDriveCameraShare({
    getChannelId: () => 'drive',
    isDriveChannel: () => true,
    getSendTransport: () => transport,
    getDevice: () => ({ canProduce: () => true }),
    waitForSendTransport: async () => transport,
    getUserId: () => 'driver',
    setUserStream: () => {},
    deleteUserStream: () => {},
    send: () => {}
  })

  await cameraShare.start()
  // Previously confirmed in landscape, but the phone is now portrait: prompt again.
  assert.equal(cameraShare.previewing.value, true)
  assert.equal(produceCalls, 0)
  cameraShare.cancelRotation()
})

test('Drive camera re-acquires the camera when the capture ends unexpectedly', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const storage = installLocalStorage()
  storage.store.set('roguecord.driveCameraRotationConfigured', 'true')
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
  })

  let getUserMediaCalls = 0
  let lastTrack = null
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          getUserMediaCalls++
          lastTrack = { contentHint: '', onended: null, readyState: 'live', stop() {} }
          return { getVideoTracks: () => [lastTrack], getTracks: () => [lastTrack] }
        }
      }
    }
  })
  context.after(() => {
    storage.restore()
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else delete globalThis.document
  })

  let produceCount = 0
  const transport = { produce: async () => { produceCount++; return { id: `p${produceCount}`, close() {}, on() {} } } }
  const cameraShare = useDriveCameraShare({
    getChannelId: () => 'drive',
    isDriveChannel: () => true,
    getSendTransport: () => transport,
    getDevice: () => ({ canProduce: () => true }),
    waitForSendTransport: async () => transport,
    getUserId: () => 'driver',
    setUserStream: () => {},
    deleteUserStream: () => {},
    send: () => {}
  })

  await cameraShare.start()
  assert.equal(produceCount, 1)
  assert.equal(getUserMediaCalls, 1)

  // The OS ends the camera track (for example the phone screen locked): re-acquire instead of
  // silently turning the share off.
  assert.equal(typeof lastTrack.onended, 'function')
  lastTrack.onended()
  await new Promise((resolve) => setImmediate(resolve))
  context.mock.timers.tick(1000)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(getUserMediaCalls, 2)
  assert.equal(produceCount, 2)
  assert.equal(cameraShare.producer.value.id, 'p2')

  cameraShare.stop()
  assert.equal(cameraShare.producer.value, null)
})
