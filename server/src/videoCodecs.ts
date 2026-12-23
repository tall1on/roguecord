import * as ortc from 'mediasoup/ortc';
import type { RtpCapabilities, RtpCodecCapability, RtpParameters } from 'mediasoup/types';

const isVideoCodec = (codec: RtpCodecCapability) => codec.kind === 'video' && !/\/rtx$/i.test(codec.mimeType);

/** Checks client-supplied capabilities; anything malformed counts as unknown. */
export function parseRtpCapabilities(value: unknown): RtpCapabilities | undefined {
  if (!value || typeof value !== 'object') return undefined;
  try {
    const capabilities = structuredClone(value) as RtpCapabilities;
    ortc.validateAndNormalizeRtpCapabilities(capabilities);
    return capabilities;
  } catch (error) {
    console.warn('[WebRTC][server] Ignoring invalid RTP capabilities', { error });
    return undefined;
  }
}

/**
 * The router's video codecs, best first, that every viewer can receive. Viewers with unknown
 * capabilities do not count, and neither do those that share no codec with the others.
 */
export function commonVideoCodecs(
  routerCodecs: RtpCodecCapability[],
  viewers: Iterable<RtpCapabilities | undefined>
): RtpCodecCapability[] {
  let common = routerCodecs.filter(isVideoCodec);
  for (const capabilities of viewers) {
    if (!capabilities) continue;
    const receivable = common.filter((codec) => ortc.canConsume({ codecs: [codec] } as unknown as RtpParameters, capabilities));
    if (receivable.length > 0) common = receivable;
  }
  return common;
}
