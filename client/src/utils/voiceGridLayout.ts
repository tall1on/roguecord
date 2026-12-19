export type VoiceGridLayout = {
  columns: number
  rows: number
  tileWidth: number
  tileHeight: number
  gap: number
  gridWidth: number
  gridHeight: number
}

const TILE_ASPECT_RATIO = 16 / 9
const DEFAULT_GAP = 16
const WIDE_GAP = 20
const WIDE_GAP_MIN_WIDTH = 720

/**
 * Chooses the tile grid that gives every box the largest possible 16:9 size inside the available
 * area (never exceeding it, so the voice area never scrolls). For each candidate column count the
 * row count follows from the tile count, and the arrangement with the largest tile wins. Partial
 * rows are centered by the view.
 */
export const computeVoiceGridLayout = (
  count: number,
  containerWidth: number,
  containerHeight: number,
  gapOverride?: number
): VoiceGridLayout => {
  const safeCount = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0))
  const width = Math.max(0, Number.isFinite(containerWidth) ? containerWidth : 0)
  const height = Math.max(0, Number.isFinite(containerHeight) ? containerHeight : 0)
  const gap = gapOverride != null && Number.isFinite(gapOverride) && gapOverride >= 0
    ? gapOverride
    : width >= WIDE_GAP_MIN_WIDTH
      ? WIDE_GAP
      : DEFAULT_GAP

  if (safeCount === 0) {
    return {
      columns: 0,
      rows: 0,
      tileWidth: 0,
      tileHeight: 0,
      gap,
      gridWidth: 0,
      gridHeight: 0
    }
  }

  if (width <= 0 || height <= 0) {
    return {
      columns: 1,
      rows: safeCount,
      tileWidth: 0,
      tileHeight: 0,
      gap,
      gridWidth: 0,
      gridHeight: 0
    }
  }

  let bestColumns = 1
  let bestRows = safeCount
  let bestTileWidth = -1

  for (let columns = 1; columns <= safeCount; columns += 1) {
    const rows = Math.ceil(safeCount / columns)
    const widthBudget = Math.max(0, width - gap * (columns - 1))
    const heightBudget = Math.max(0, height - gap * (rows - 1))
    const tileWidth = Math.min(
      widthBudget / columns,
      (heightBudget / rows) * TILE_ASPECT_RATIO
    )
    if (tileWidth > bestTileWidth + 1e-6) {
      bestTileWidth = tileWidth
      bestColumns = columns
      bestRows = rows
    }
  }

  const tileWidth = Math.max(0, bestTileWidth)
  const tileHeight = tileWidth / TILE_ASPECT_RATIO
  const gridWidth = tileWidth > 0 ? bestColumns * tileWidth + gap * (bestColumns - 1) : 0
  const gridHeight = tileWidth > 0 ? bestRows * tileHeight + gap * (bestRows - 1) : 0
  return {
    columns: bestColumns,
    rows: bestRows,
    tileWidth,
    tileHeight,
    gap,
    gridWidth,
    gridHeight
  }
}
