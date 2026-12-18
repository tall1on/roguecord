import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anonymizeIpAddress,
  clearVoiceChannelStats,
  getVoiceClientStats,
  removeVoiceClientStats,
  sanitizeVoiceClientStats,
  storeVoiceClientStats
} from '../src/voiceAnalytics';

test('anonymizeIpAddress masks IPv4, IPv6, mapped IPv4 and mDNS addresses', () => {
  assert.equal(anonymizeIpAddress('203.0.113.42'), '203.0.x.x');
  assert.equal(anonymizeIpAddress('::ffff:192.168.1.25'), '192.168.x.x');
  assert.equal(anonymizeIpAddress('2001:db8:abcd:1234::1'), '2001:db8:xxxx:xxxx:xxxx:xxxx');
  assert.equal(anonymizeIpAddress('deadbeef-1234.local'), 'hidden.local');
  assert.equal(anonymizeIpAddress('rc.example.de'), null);
  assert.equal(anonymizeIpAddress(undefined), null);
});

test('sanitizeVoiceClientStats masks addresses and caps collections', () => {
  const sanitized = sanitizeVoiceClientStats({
    timestamp: 1234,
    stats: {
      transports: [{
        direction: 'send',
        transport_id: 't1',
        connection_state: 'connected',
        out_bitrate_kbps: 64.5,
        local_candidates: [{ candidate_type: 'relay', protocol: 'udp', address: '203.0.113.9', port: 49160, url: 'turn:user:pass@turn.example.de:3478?transport=udp' }],
        selected_candidate_pair: {
          state: 'succeeded',
          nominated: true,
          current_round_trip_time_ms: 23.4,
          local_candidate: { candidate_type: 'relay', protocol: 'udp', address: '203.0.113.9', port: 49160 },
          remote_candidate: { candidate_type: 'host', protocol: 'udp', address: '198.51.100.7', port: 10001 }
        },
        streams: Array.from({ length: 50 }, (_, index) => ({ kind: 'audio', ssrc: index, bytes: 100 }))
      }]
    }
  });

  assert.ok(sanitized);
  assert.equal(sanitized.client_timestamp, 1234);
  assert.equal(sanitized.transports.length, 1);
  const transport = sanitized.transports[0];
  assert.equal(transport.out_bitrate_kbps, 64.5);
  assert.equal(transport.local_candidates[0].address, '203.0.x.x');
  assert.equal(transport.local_candidates[0].url, 'turn://turn.example.de:3478?transport=udp');
  assert.equal(transport.selected_candidate_pair?.local_candidate?.address, '203.0.x.x');
  assert.equal(transport.selected_candidate_pair?.remote_candidate?.address, '198.51.x.x');
  assert.equal(transport.streams.length, 40);
  assert.deepEqual(sanitized.transports[0].streams[0], {
    kind: 'audio',
    direction: null,
    codec: null,
    ssrc: 0,
    mid: null,
    rid: null,
    track_id: null,
    bitrate_kbps: null,
    bytes: 100,
    packets: 0,
    packets_lost: 0,
    packet_loss_percent: null,
    jitter_ms: null,
    audio_level: null,
    total_audio_energy: null,
    frame_width: null,
    frame_height: null,
    frames_per_second: null,
    frames_dropped: null,
    frames_encoded: null,
    frames_decoded: null,
    key_frames_encoded: null,
    key_frames_decoded: null,
    quality_limitation_reason: null,
    nack_count: null,
    pli_count: null,
    fir_count: null,
  });
});

test('client stats store is scoped per channel and cleaned up', () => {
  clearVoiceChannelStats('channel-a');
  const stored = storeVoiceClientStats('channel-a', 'user-1', {
    timestamp: 500,
    stats: { transports: [{ direction: 'recv', transport_id: 't2' }] }
  });
  assert.ok(stored);
  assert.equal(getVoiceClientStats('channel-a', 'user-1')?.clientTimestamp, 500);
  assert.equal(getVoiceClientStats('channel-b', 'user-1'), null);
  removeVoiceClientStats('channel-a', 'user-1');
  assert.equal(getVoiceClientStats('channel-a', 'user-1'), null);
  clearVoiceChannelStats('channel-a');
});
