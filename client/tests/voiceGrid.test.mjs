import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let computeVoiceGridLayout

before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom' })
  ;({ computeVoiceGridLayout } = await server.ssrLoadModule('/src/utils/voiceGridLayout.ts'))
})

after(async () => server?.close())

const TILE_RATIO = 16 / 9

test('single tile fills the available area with exact 16:9 bounds', () => {
  const exact = computeVoiceGridLayout(1, 1600, 900)
  assert.equal(exact.columns, 1)
  assert.equal(exact.rows, 1)
  assert.ok(Math.abs(exact.tileWidth - 1600) < 1e-6)
  assert.ok(Math.abs(exact.tileHeight - 900) < 1e-6)
  assert.ok(Math.abs(exact.tileWidth / exact.tileHeight - TILE_RATIO) < 1e-9)

  const heightLimited = computeVoiceGridLayout(1, 2560, 900)
  assert.ok(Math.abs(heightLimited.tileWidth - 1600) < 1e-6)
  assert.ok(Math.abs(heightLimited.tileHeight - 900) < 1e-6)
  assert.ok(heightLimited.gridWidth <= 2560)
  assert.ok(heightLimited.gridHeight <= 900)

  const widthLimited = computeVoiceGridLayout(1, 1000, 900)
  assert.ok(Math.abs(widthLimited.tileWidth - 1000) < 1e-6)
  assert.ok(Math.abs(widthLimited.tileHeight - 562.5) < 1e-6)
})

test('multi-tile layout picks the largest 16:9 boxes and never exceeds the container', () => {
  const twoWide = computeVoiceGridLayout(2, 1600, 900)
  assert.equal(twoWide.columns, 2)
  assert.equal(twoWide.rows, 1)
  assert.ok(Math.abs(twoWide.tileWidth - 790) < 1e-6)
  assert.ok(twoWide.gridWidth <= 1600 + 1e-6)
  assert.ok(twoWide.gridHeight <= 900 + 1e-6)

  // Three 16:9 tiles fit larger as 2 + 1 centered than as a single row of three.
  const three = computeVoiceGridLayout(3, 1600, 900)
  assert.equal(three.columns, 2)
  assert.equal(three.rows, 2)
  assert.ok(three.tileWidth > 780)
  assert.ok(three.gridWidth <= 1600 + 1e-6)
  assert.ok(three.gridHeight <= 900 + 1e-6)

  const five = computeVoiceGridLayout(5, 1600, 900)
  assert.equal(five.columns, 3)
  assert.equal(five.rows, 2)
  assert.ok(five.tileWidth > 500)
  assert.ok(five.gridWidth <= 1600 + 1e-6)
  assert.ok(five.gridHeight <= 900 + 1e-6)
})

test('layout maximizes tile size across many participant counts and container shapes', () => {
  const containers = [
    [1920, 1080],
    [1440, 900],
    [1280, 720],
    [900, 700],
    [800, 1200],
    [500, 400],
    [390, 700]
  ]

  for (const [width, height] of containers) {
    for (let count = 1; count <= 12; count += 1) {
      const layout = computeVoiceGridLayout(count, width, height)
      const gap = layout.gap
      assert.ok(Number.isFinite(layout.tileWidth) && layout.tileWidth > 0, `tile width for ${count} in ${width}x${height}`)
      assert.ok(Number.isFinite(layout.tileHeight) && layout.tileHeight > 0)
      assert.ok(Math.abs(layout.tileWidth / layout.tileHeight - TILE_RATIO) < 1e-9)
      assert.ok(layout.columns * layout.rows >= count)
      assert.ok(layout.rows === Math.ceil(count / layout.columns))
      assert.ok(layout.gridWidth <= width + 1e-6, `grid width ${layout.gridWidth} > ${width}`)
      assert.ok(layout.gridHeight <= height + 1e-6, `grid height ${layout.gridHeight} > ${height}`)

      let bestCandidate = 0
      for (let columns = 1; columns <= count; columns += 1) {
        const rows = Math.ceil(count / columns)
        const candidate = Math.min(
          Math.max(0, width - gap * (columns - 1)) / columns,
          (Math.max(0, height - gap * (rows - 1)) / rows) * TILE_RATIO
        )
        bestCandidate = Math.max(bestCandidate, candidate)
      }
      assert.ok(Math.abs(layout.tileWidth - bestCandidate) < 1e-6, `not optimal for ${count} in ${width}x${height}`)
    }
  }
})

test('layout handles empty, unmeasured and invalid inputs safely', () => {
  for (const count of [0, -3, Number.NaN]) {
    const layout = computeVoiceGridLayout(count, 1600, 900)
    assert.equal(layout.columns, 0)
    assert.equal(layout.rows, 0)
    assert.equal(layout.tileWidth, 0)
    assert.equal(layout.tileHeight, 0)
    assert.equal(layout.gridWidth, 0)
    assert.equal(layout.gridHeight, 0)
  }

  const unmeasured = computeVoiceGridLayout(4, 0, 0)
  assert.equal(unmeasured.tileWidth, 0)
  assert.equal(unmeasured.tileHeight, 0)
  assert.equal(unmeasured.gridWidth, 0)
  assert.equal(unmeasured.gridHeight, 0)
  assert.ok(Number.isFinite(unmeasured.columns) && unmeasured.columns >= 1)

  const invalid = computeVoiceGridLayout(2, Number.NaN, Number.POSITIVE_INFINITY)
  assert.equal(invalid.tileWidth, 0)
  assert.ok(Number.isFinite(invalid.gridWidth))

  assert.equal(computeVoiceGridLayout(1, 1600, 900).gap, 20)
  assert.equal(computeVoiceGridLayout(1, 600, 900).gap, 16)
  assert.equal(computeVoiceGridLayout(1, 1600, 900, 8).gap, 8)
})
