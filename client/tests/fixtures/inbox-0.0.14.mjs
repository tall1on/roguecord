// What version 0.0.14 does with the content of a packet, copied from `inboxContent.ts` and `receive` in `inboxWorker.ts` of
// that version. People still use it, so do not change this file.

const MAX_IMAGE_URL = 12800
const MAX_CAPTION = 350
const MAX_TEXT = 1500

export function validContent(text, image) {
  if (typeof text !== 'string') return false
  if (image === undefined) return text.length <= MAX_TEXT && !!text.trim()
  return text.length <= MAX_CAPTION && typeof image === 'string' && image.length <= MAX_IMAGE_URL
    && /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)
}

const valid = (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)

/** `shown` is what the person sees, `lost` means that the message disappears without a trace, `ignored` that nothing changes. */
export function receive(data, sender, me, history = new Map()) {
  if (data?.kind === 'text') {
    const { members, text, image } = data
    if (!Array.isArray(members) || members.length > 10 || !members.every(valid) || !members.includes(sender)
      || !members.includes(me) || new Set(members).size !== members.length
      || !validContent(text, image)) return { result: 'lost' }
    return { result: 'shown', text, image }
  }
  if (valid(data?.ref) && (data.kind === 'Read' || data.kind === 'Delivered')) {
    if (history.has(`${me}:${data.ref}`)) return { result: 'receipt' }
  }
  return { result: 'ignored' }
}
