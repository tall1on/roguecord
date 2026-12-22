import assert from 'node:assert/strict';
import test from 'node:test';
import { getClientIceConfig, parseUdpTurnUrls } from '../src/turn';

test('TURN config is optional when no public announced address is configured', () => {
  assert.deepEqual(getClientIceConfig({}), {});
  assert.deepEqual(getClientIceConfig({ MEDIASOUP_ANNOUNCED_IP: '127.0.0.1' }), {});
  assert.deepEqual(getClientIceConfig({ MEDIASOUP_ANNOUNCED_IP: 'localhost' }), {});
  assert.deepEqual(parseUdpTurnUrls(undefined), []);
  assert.deepEqual(parseUdpTurnUrls('   '), []);
});

test('TURN URLs default to turn:<MEDIASOUP_ANNOUNCED_IP>:3478?transport=udp', () => {
  assert.deepEqual(getClientIceConfig({ MEDIASOUP_ANNOUNCED_IP: 'rc.example.de' }), {
    iceServers: [{
      urls: ['turn:rc.example.de:3478?transport=udp'],
      username: 'roguecord',
      credential: 'change-me'
    }],
    iceTransportPolicy: 'all' // Nobody said that Coturn exists, so direct connections must stay possible.
  });
  assert.equal(getClientIceConfig({ MEDIASOUP_ANNOUNCED_IP: 'rc.example.de', TURN_ICE_TRANSPORT_POLICY: 'relay' }).iceTransportPolicy, 'relay');
  assert.deepEqual(getClientIceConfig({ MEDIASOUP_ANNOUNCED_IP: '2001:db8::1' }).iceServers?.[0].urls, [
    'turn:[2001:db8::1]:3478?transport=udp'
  ]);
  assert.deepEqual(getClientIceConfig({ MEDIASOUP_ANNOUNCED_IP: 'rc.example.de', TURN_URLS: 'off' }), {});
  assert.deepEqual(getClientIceConfig({ MEDIASOUP_ANNOUNCED_IP: 'rc.example.de', TURN_URLS: 'turns:rc.example.de:5349' }), {});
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

test('client ICE config uses defaults, supports all policy, and rejects partial credentials', () => {
  assert.deepEqual(getClientIceConfig({
    TURN_URLS: 'turn:turn.example.com:3478?transport=udp'
  }), {
    iceServers: [{
      urls: ['turn:turn.example.com:3478?transport=udp'],
      username: 'roguecord',
      credential: 'change-me'
    }],
    iceTransportPolicy: 'relay'
  });

  assert.equal(getClientIceConfig({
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
    MEDIASOUP_ANNOUNCED_IP: 'rc.example.de',
    TURN_USERNAME: 'roguecord',
    TURN_PASSWORD: 'change-me'
  }), {});
});
