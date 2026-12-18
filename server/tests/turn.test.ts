import assert from 'node:assert/strict';
import test from 'node:test';
import { getClientIceConfig, parseUdpTurnUrls } from '../src/turn';

test('TURN config is optional when TURN_URLS is unset', () => {
  assert.deepEqual(getClientIceConfig({}), {});
  assert.deepEqual(parseUdpTurnUrls(undefined), []);
  assert.deepEqual(parseUdpTurnUrls('   '), []);
});

test('only UDP turn: URLs are accepted and normalized', () => {
  assert.deepEqual(parseUdpTurnUrls([
    'turn:turn.example.com:3478',
    'turn:turn2.example.com:3478?transport=udp',
    'turn:turn.example.com:3478?transport=udp',
    'TURN:turn3.example.com:3478?transport=UDP',
    'turns:turn.example.com:5349?transport=udp',
    'turn:turn.example.com:3478?transport=tcp',
    'stun:stun.example.com:3478'
  ].join(', ')), [
    'turn:turn.example.com:3478?transport=udp',
    'turn:turn2.example.com:3478?transport=udp',
    'turn:turn3.example.com:3478?transport=udp'
  ]);
});

test('client ICE config uses UDP TURN credentials and relay policy by default', () => {
  const config = getClientIceConfig({
    TURN_URLS: 'turn:turn.example.com:3478?transport=udp,turns:secure.example.com:5349',
    TURN_USERNAME: 'roguecord',
    TURN_PASSWORD: 'change-me'
  });

  assert.deepEqual(config, {
    iceServers: [{
      urls: ['turn:turn.example.com:3478?transport=udp'],
      username: 'roguecord',
      credential: 'change-me'
    }],
    iceTransportPolicy: 'relay'
  });
});

test('client ICE config supports all policy and rejects missing credentials', () => {
  assert.deepEqual(getClientIceConfig({
    TURN_URLS: 'turn:turn.example.com:3478?transport=udp',
    TURN_USERNAME: 'roguecord',
    TURN_PASSWORD: 'change-me',
    TURN_ICE_TRANSPORT_POLICY: 'all'
  }).iceTransportPolicy, 'all');

  assert.deepEqual(getClientIceConfig({
    TURN_URLS: 'turn:turn.example.com:3478?transport=udp',
    TURN_USERNAME: 'roguecord'
  }), {});

  assert.deepEqual(getClientIceConfig({
    TURN_URLS: 'turns:turn.example.com:5349,turn:turn.example.com:3478?transport=tcp',
    TURN_USERNAME: 'roguecord',
    TURN_PASSWORD: 'change-me'
  }), {});
});
