// Leave space for the group roster, escaped caption and nested encrypted
// envelopes inside the relay's 49,152-character packet limit.
export const MAX_IMAGE_URL = 12800
export const MAX_CAPTION = 350
export const MAX_TEXT = 1500

export function validContent(text: unknown, image: unknown) {
  if (typeof text !== 'string') return false
  if (image === undefined) return text.length <= MAX_TEXT && !!text.trim()
  return text.length <= MAX_CAPTION && typeof image === 'string' && image.length <= MAX_IMAGE_URL
    && /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)
}
