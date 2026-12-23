import { reduceCodecs } from 'mediasoup-client/ortc'
import type { types } from 'mediasoup-client'
import { isIOS } from './isIOS'

type Codec = types.RtpCodecCapability

const includesCodec = (codecs: Array<Codec | types.RtpCodecParameters>, wanted: Codec): boolean => {
  try {
    return reduceCodecs(codecs as types.RtpCodecParameters[], wanted).length > 0
  } catch {
    return false
  }
}

/**
 * What this device can be sent. Only the newest iPhones decode AV1 at all, and some iOS versions
 * offer it but never decode a frame (WebKit bug 272610), so iOS never asks for it.
 */
export const receivableRtpCapabilities = (capabilities: types.RtpCapabilities, ios = isIOS()): types.RtpCapabilities => {
  if (!ios) return capabilities
  const isAv1 = (codec: Codec) => codec.mimeType.toLowerCase() === 'video/av1'
  const payloadTypes = new Set(capabilities.codecs?.filter(isAv1).map(codec => codec.preferredPayloadType))
  return {
    ...capabilities,
    codecs: capabilities.codecs?.filter(codec => !isAv1(codec)
      && !(codec.mimeType.toLowerCase() === 'video/rtx' && payloadTypes.has(codec.parameters?.apt as number)))
  }
}

/** The best codec all viewers can receive and this device can send. */
export const pickVideoCodec = (sendable: Codec[], accepted: Codec[] | undefined): Codec | undefined =>
  accepted?.find(codec => includesCodec(sendable, codec))

export type CodecFit = 'best' | 'usable' | 'unusable'

/** How well a running producer suits its viewers. With nothing to switch to, it is the best there is. */
export const rateVideoCodec = (
  producerCodecs: types.RtpCodecParameters[], sendable: Codec[], accepted: Codec[] | undefined
): CodecFit => {
  const best = pickVideoCodec(sendable, accepted)
  if (!best || includesCodec(producerCodecs, best)) return 'best'
  return accepted!.some(codec => includesCodec(producerCodecs, codec)) ? 'usable' : 'unusable'
}
