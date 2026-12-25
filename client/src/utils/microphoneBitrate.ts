const MAX_BITRATE_BPS = 384_000

/** bit/s for the microphone in a channel. Channels without a setting use the best quality. */
export const microphoneBitrate = (channel?: { audio_bitrate?: number | null }): number =>
  channel?.audio_bitrate ? Math.min(MAX_BITRATE_BPS, channel.audio_bitrate * 1000) : MAX_BITRATE_BPS

/** The codec allows the most, and the encoding holds the limit of the channel, which can change during a call. */
export const microphoneProducerOptions = (track: MediaStreamTrack, maxBitrate: number) => ({
  track,
  encodings: [{ maxBitrate }],
  codecOptions: { opusMaxAverageBitrate: MAX_BITRATE_BPS }
})

export const setMicrophoneBitrate = async (producer: any, maxBitrate: number): Promise<void> => {
  if (!producer || producer.closed) return
  try {
    await producer.setRtpEncodingParameters({ maxBitrate })
  } catch (error) {
    console.warn('Could not change the audio quality:', error)
  }
}
