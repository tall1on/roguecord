// The media of private calls is encrypted from device to device, below the encryption of the connection to the server. Each side
// gives one half of the secret through the encrypted messages, and each source of each side has a key of its own.

export type CallSource = 'microphone' | 'camera' | 'screen' | 'sound'
export const CALL_SOURCES: CallSource[] = ['microphone', 'camera', 'screen', 'sound']
export type CallSecrets = { room: string; caller: string; callee: string; letter: string; callerSecret: string; calleeSecret: string }
type FrameData = ArrayBuffer | ArrayBufferView<ArrayBuffer>

const TAG = 16
const COUNTER = 4
/** Sounds are filled up to steps of this many bytes, because their length tells something about what is said. */
const SOUND_STEP = 64
/** How far frames can be late. */
const WINDOW = 1024

const text = new TextEncoder()
const bytesOf = (data: FrameData) => ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data)
const isPicture = (source: CallSource) => source === 'camera' || source === 'screen'
/** The server has to see where a VP8 picture starts. That part stays readable, but nobody can change it. */
const headerLength = (source: CallSource, data: Uint8Array) => !isPicture(source) ? 0 : data.length && !(data[0]! & 1) ? 10 : 3
const ivFor = (counter: Uint8Array) => {
  const iv = new Uint8Array(12)
  iv.set(counter, 8)
  return iv
}

export const createCallSecret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))

/** Returns the key for what this person sends from this source. */
export async function createCallKeys({ room, caller, callee, letter, callerSecret, calleeSecret }: CallSecrets) {
  const secret = Uint8Array.from(atob(callerSecret) + atob(calleeSecret), (char) => char.charCodeAt(0))
  if (secret.length !== 64 || caller === callee) throw new Error('Invalid secrets')
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  return (sender: string, source: CallSource, usage: 'encrypt' | 'decrypt') => {
    const info = text.encode(JSON.stringify(['roguecord private call 1', caller, callee, letter, sender, source]))
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: text.encode(room), info }, base, { name: 'AES-GCM', length: 256 }, false, [usage])
  }
}

/** Use one for all frames of a key, because a counter must never repeat. */
export function createSealer(key: CryptoKey, source: CallSource, first = 0) {
  let next = first
  return async (data: FrameData): Promise<ArrayBuffer> => {
    if (next > 0xffffffff) throw new Error('This key is used up')
    const frame = bytesOf(data)
    const header = headerLength(source, frame)
    if (frame.length < header) throw new Error('Too short')
    const clear = frame.slice(0, header)
    let plain = frame.slice(header)
    if (!isPicture(source)) {
      plain = new Uint8Array(Math.ceil((frame.length + 2) / SOUND_STEP) * SOUND_STEP)
      new DataView(plain.buffer).setUint16(0, frame.length)
      plain.set(frame, 2)
    }
    const counter = new Uint8Array(COUNTER)
    new DataView(counter.buffer).setUint32(0, next++)
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: ivFor(counter), additionalData: clear }, key, plain)
    const result = new Uint8Array(header + sealed.byteLength + COUNTER)
    result.set(clear)
    result.set(new Uint8Array(sealed), header)
    result.set(counter, header + sealed.byteLength)
    return result.buffer
  }
}

/** Throws for everything that the other side did not send just now. */
export function createOpener(key: CryptoKey, source: CallSource) {
  /** The last counter in each place, plus one. */
  const seen = new Float64Array(WINDOW)
  let highest = -1
  return async (data: FrameData): Promise<ArrayBuffer> => {
    const frame = bytesOf(data)
    const header = headerLength(source, frame)
    if (frame.length < header + TAG + COUNTER) throw new Error('Too short')
    const counter = frame.slice(-COUNTER)
    const count = new DataView(counter.buffer).getUint32(0)
    const isOld = () => count <= highest - WINDOW || seen[count % WINDOW]! > count
    if (isOld()) throw new Error('Repeated')
    const clear = frame.slice(0, header)
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivFor(counter), additionalData: clear }, key, frame.slice(header, -COUNTER)))
    if (isOld()) throw new Error('Repeated')
    seen[count % WINDOW] = count + 1
    highest = Math.max(highest, count)
    if (!isPicture(source)) {
      const length = new DataView(plain.buffer).getUint16(0)
      if (length + 2 > plain.length) throw new Error('Invalid length')
      return plain.slice(2, length + 2).buffer
    }
    const result = new Uint8Array(header + plain.length)
    result.set(clear)
    result.set(plain, header)
    return result.buffer
  }
}

/** Without this, a call would only be encrypted up to the server, so there is none. */
export const canEncryptCalls = () => typeof RTCRtpSender === 'function'
  && ((typeof RTCRtpScriptTransform === 'function' && 'transform' in RTCRtpSender.prototype) || 'createEncodedStreams' in RTCRtpSender.prototype)
