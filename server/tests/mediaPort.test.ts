import assert from 'node:assert/strict';
import test from 'node:test';
import type { Router, WebRtcTransport } from 'mediasoup/types';
import { createReachableTransport } from '../src/mediasoup';

/** Hands out these ports one after another, like a worker that never gives away one that is in use. */
function fakeRouter(ports: number[]) {
  const open = new Set<number>();
  const createWebRtcTransport = async () => {
    const port = ports.shift();
    if (port === undefined) throw new Error('no free port');
    assert.ok(!open.has(port));
    open.add(port);
    return { iceCandidates: [{ port }], close: () => open.delete(port) } as unknown as WebRtcTransport;
  };
  return { open, router: { createWebRtcTransport } as unknown as Router };
}

test('a transport never uses the port that browsers block, and does not leak the one it gave back', async () => {
  const usual = fakeRouter([10079, 10081]);
  assert.equal((await createReachableTransport(usual.router, {} as never)).iceCandidates[0]!.port, 10079);
  assert.deepEqual([...usual.open], [10079]);

  const blocked = fakeRouter([10080, 10081]);
  assert.equal((await createReachableTransport(blocked.router, {} as never)).iceCandidates[0]!.port, 10081);
  assert.deepEqual([...blocked.open], [10081]);

  const full = fakeRouter([10080]);
  await assert.rejects(createReachableTransport(full.router, {} as never), /no free port/);
  assert.equal(full.open.size, 0);
});
