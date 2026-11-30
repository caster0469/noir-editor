type Color = readonly [red: number, green: number, blue: number, alpha: number]

function channels(hex: string): Color {
  if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(hex)) {
    throw new RangeError(`Expected #RRGGBB or #RRGGBBAA, got ${hex}`)
  }
  const byte = (index: number) =>
    parseInt(hex.slice(index, index + 2), 16) / 255
  return [byte(1), byte(3), byte(5), hex.length === 9 ? byte(7) : 1]
}

function over(foreground: Color, background: Color): Color {
  const alpha = foreground[3]
  return [
    foreground[0] * alpha + background[0] * (1 - alpha),
    foreground[1] * alpha + background[1] * (1 - alpha),
    foreground[2] * alpha + background[2] * (1 - alpha),
    1
  ]
}

function luminance([red, green, blue]: Color) {
  const linear = (channel: number) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

// Backdrops are ordered nearest to farthest, with an opaque base.
export function contrastRatio(
  foreground: string,
  background: string,
  ...backdrops: string[]
) {
  const [substrate = background, ...layers] = [
    background,
    ...backdrops
  ].reverse()
  const base = channels(substrate)
  if (base[3] !== 1) throw new RangeError('An opaque backdrop is required')
  const rendered = layers.reduce(
    (under, layer) => over(channels(layer), under),
    base
  )
  const first = luminance(over(channels(foreground), rendered))
  const second = luminance(rendered)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}
