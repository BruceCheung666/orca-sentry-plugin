// Redraws the header of assets/cover.png: a list of features with simple icons under the title.
// macOS only, needed solely to regenerate the cover; not part of the plugin or the gate.
//
// Run:    swift tools/cover-header.swift assets/cover-base.png assets/cover.png
// Input:  assets/cover-base.png — the 1600x1000 cover as it was before the list (icon, title, "Unofficial plugin"
//         and a one-line subtitle in the header, demo-data screenshot below). The script erases the old subtitle,
//         draws FEATURES, grows the header as needed and shifts the screenshot down (its bottom is cropped).
// Output: a 1600x1000 PNG. To add or change a feature, edit FEATURES below (4–6 items: two rows, columns follow).
import AppKit

let W = 1600
let H = 1000

// --- Features: label + icon, the only thing to edit. Icons are drawn in a 30x30 box, top-left origin. ---
struct Feature {
  let label: String
  let icon: (CGContext) -> Void
}

func line(_ ctx: CGContext, _ pts: [(CGFloat, CGFloat)], close: Bool = false) {
  ctx.move(to: CGPoint(x: pts[0].0, y: pts[0].1))
  for p in pts.dropFirst() {
    ctx.addLine(to: CGPoint(x: p.0, y: p.1))
  }
  if close {
    ctx.closePath()
  }
}

func iconServer(_ ctx: CGContext) {
  for i in 0..<3 {
    let y = CGFloat(i) * 9.5 + 1.5
    ctx.addPath(
      CGPath(roundedRect: CGRect(x: 2, y: y, width: 26, height: 7.5), cornerWidth: 2.5, cornerHeight: 2.5, transform: nil))
    ctx.strokePath()
    ctx.fillEllipse(in: CGRect(x: 6, y: y + 2.4, width: 2.8, height: 2.8))
  }
}

func iconConnections(_ ctx: CGContext) {
  let nodes: [(CGFloat, CGFloat)] = [(15, 6), (5.5, 23), (24.5, 23)]
  line(ctx, nodes, close: true)
  ctx.strokePath()
  for n in nodes {
    let r = CGRect(x: n.0 - 4.5, y: n.1 - 4.5, width: 9, height: 9)
    // Knock out the lines under the node (header background), then outline it.
    ctx.setFillColor(NSColor(srgbRed: 20 / 255, green: 20 / 255, blue: 32 / 255, alpha: 1).cgColor)
    ctx.fillEllipse(in: r)
    ctx.strokeEllipse(in: r)
  }
}

func iconCheck(_ ctx: CGContext) {
  ctx.strokeEllipse(in: CGRect(x: 2, y: 2, width: 26, height: 26))
  line(ctx, [(9, 15.5), (13.5, 20), (21.5, 10.5)])
  ctx.strokePath()
}

func iconBell(_ ctx: CGContext) {
  ctx.move(to: CGPoint(x: 4.5, y: 22))
  ctx.addLine(to: CGPoint(x: 7.5, y: 19.5))
  ctx.addCurve(to: CGPoint(x: 15, y: 5.5), control1: CGPoint(x: 7.5, y: 12), control2: CGPoint(x: 10, y: 5.5))
  ctx.addCurve(to: CGPoint(x: 22.5, y: 19.5), control1: CGPoint(x: 20, y: 5.5), control2: CGPoint(x: 22.5, y: 12))
  ctx.addLine(to: CGPoint(x: 25.5, y: 22))
  ctx.closePath()
  ctx.strokePath()
  ctx.fillEllipse(in: CGRect(x: 12.4, y: 24.2, width: 5.2, height: 5.2))
  ctx.fillEllipse(in: CGRect(x: 13.6, y: 1.2, width: 2.8, height: 2.8))
}

func iconBranch(_ ctx: CGContext) {
  line(ctx, [(8, 9), (8, 21)])
  ctx.move(to: CGPoint(x: 22, y: 12))
  ctx.addCurve(to: CGPoint(x: 8, y: 19), control1: CGPoint(x: 22, y: 18), control2: CGPoint(x: 8, y: 14))
  ctx.strokePath()
  for n: (CGFloat, CGFloat) in [(8, 5.5), (8, 24.5), (22, 8)] {
    let r = CGRect(x: n.0 - 3.8, y: n.1 - 3.8, width: 7.6, height: 7.6)
    ctx.setFillColor(NSColor(srgbRed: 20 / 255, green: 20 / 255, blue: 32 / 255, alpha: 1).cgColor)
    ctx.fillEllipse(in: r)
    ctx.strokeEllipse(in: r)
  }
}

func iconPrompt(_ ctx: CGContext) {
  ctx.addPath(CGPath(roundedRect: CGRect(x: 2, y: 4, width: 26, height: 22), cornerWidth: 4, cornerHeight: 4, transform: nil))
  ctx.strokePath()
  line(ctx, [(8, 11), (13, 15), (8, 19)])
  ctx.strokePath()
  line(ctx, [(16, 20), (22, 20)])
  ctx.strokePath()
}

let FEATURES: [Feature] = [
  Feature(label: "Self-hosted & sentry.io", icon: iconServer),
  Feature(label: "Sentry-style actions + Undo", icon: iconCheck),
  Feature(label: "Fix in worktree", icon: iconBranch),
  Feature(label: "Linked issues, close on merge", icon: iconConnections),
  Feature(label: "MCP for agents", icon: iconPrompt),
  Feature(label: "New-issue alerts", icon: iconBell),
]

// --- Layout (px at 1600 wide). The base cover: header rows 0..168, the window border starts at row 169. ---
let baseHeaderBottom = 169
let gridLeft: CGFloat = 220  // aligned with the title
let gridFirstCenter: CGFloat = 152
let rowPitch: CGFloat = 40
let iconBox: CGFloat = 30
let iconTextGap: CGFloat = 14
let colGap: CGFloat = 70
let bottomGap: CGFloat = 28
let fontSize: CGFloat = 24
// Erased old subtitle line in the base: x range and rows (row 114 is clean and serves as the reference).
let eraseX0 = 205
let eraseX1 = 800
let eraseY0 = 115
let eraseY1 = 143
let refY = 114

let accent = NSColor(srgbRed: 167 / 255, green: 152 / 255, blue: 247 / 255, alpha: 1)
let textColor = NSColor(srgbRed: 226 / 255, green: 226 / 255, blue: 232 / 255, alpha: 1)

let args = CommandLine.arguments
if args.count != 3 {
  FileHandle.standardError.write("usage: swift tools/cover-header.swift <base.png> <out.png>\n".data(using: .utf8)!)
  exit(2)
}
let rep = NSBitmapImageRep(data: try! Data(contentsOf: URL(fileURLWithPath: args[1])))!
if rep.pixelsWide != W || rep.pixelsHigh != H {
  FileHandle.standardError.write("base must be \(W)x\(H)\n".data(using: .utf8)!)
  exit(2)
}
let baseImage = rep.cgImage!

let rows = 2
let cols = Int((Double(FEATURES.count) / Double(rows)).rounded(.up))
let lastCenter = gridFirstCenter + CGFloat(rows - 1) * rowPitch
let newHeaderBottom = Int((lastCenter + iconBox / 2 + bottomGap).rounded())
let shift = max(0, newHeaderBottom - baseHeaderBottom)

let srgb = baseImage.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB)!  // the base's own space: no conversions
let ctx = CGContext(
  data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: srgb,
  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
// From here on: top-left origin.
ctx.translateBy(x: 0, y: CGFloat(H))
ctx.scaleBy(x: 1, y: -1)
NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)

// Copies base rows [srcY, srcY+srcH) into rows [dstY, dstY+dstH) (stretched when the heights differ).
func strip(_ srcY: Int, _ srcH: Int, _ dstY: Int, _ dstH: Int) {
  guard dstH > 0, let part = baseImage.cropping(to: CGRect(x: 0, y: srcY, width: W, height: srcH)) else {
    return
  }
  ctx.saveGState()
  ctx.translateBy(x: 0, y: CGFloat(dstY + dstH))
  ctx.scaleBy(x: 1, y: -1)
  ctx.draw(part, in: CGRect(x: 0, y: 0, width: W, height: dstH))
  ctx.restoreGState()
}

strip(0, baseHeaderBottom, 0, baseHeaderBottom)  // header
strip(baseHeaderBottom - 1, 1, baseHeaderBottom, shift)  // header grows: the last clean row is smooth, repeat it
strip(baseHeaderBottom, H - baseHeaderBottom - shift, baseHeaderBottom + shift, H - baseHeaderBottom - shift)  // screenshot

// Raw base bytes, in the base's own colour space (same as ctx): colorAt + conversion shifts the dark tones.
let baseBytes = rep.bitmapData!
func rgb(_ x: Int, _ y: Int) -> (CGFloat, CGFloat, CGFloat) {
  let o = y * rep.bytesPerRow + x * rep.samplesPerPixel
  return (CGFloat(baseBytes[o]) / 255, CGFloat(baseBytes[o + 1]) / 255, CGFloat(baseBytes[o + 2]) / 255)
}

// Erase the old subtitle line: the clean row above it, scaled by the vertical fade measured at both ends.
let patchW = eraseX1 - eraseX0 + 1
let patchH = eraseY1 - eraseY0 + 1
var patch = [UInt8](repeating: 255, count: patchW * patchH * 4)
let l0 = rgb(eraseX0, refY)
let r0 = rgb(eraseX1, refY)
for y in eraseY0...eraseY1 {
  let l = rgb(eraseX0, y)
  let r = rgb(eraseX1, y)
  for x in eraseX0...eraseX1 {
    let t = CGFloat(x - eraseX0) / CGFloat(eraseX1 - eraseX0)
    let b = rgb(x, refY)
    func ch(_ v: CGFloat, _ a0: CGFloat, _ a: CGFloat, _ c0: CGFloat, _ c: CGFloat) -> UInt8 {
      return UInt8(max(0, min(255, (v * ((a / a0) * (1 - t) + (c / c0) * t) * 255).rounded())))
    }
    let o = ((y - eraseY0) * patchW + (x - eraseX0)) * 4
    patch[o] = ch(b.0, l0.0, l.0, r0.0, r.0)
    patch[o + 1] = ch(b.1, l0.1, l.1, r0.1, r.1)
    patch[o + 2] = ch(b.2, l0.2, l.2, r0.2, r.2)
  }
}
// Drawn as an image, like the strips: solid fills and raw bytes did not match their tones in the output.
let patchImage = CGImage(
  width: patchW, height: patchH, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: patchW * 4, space: srgb,
  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: CGDataProvider(data: Data(patch) as CFData)!,
  decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
ctx.saveGState()
ctx.translateBy(x: CGFloat(eraseX0), y: CGFloat(eraseY1 + 1))
ctx.scaleBy(x: 1, y: -1)
ctx.draw(patchImage, in: CGRect(x: 0, y: 0, width: patchW, height: patchH))
ctx.restoreGState()

// Feature grid: row-major, left-aligned at the title, column width follows the widest label.
let font = NSFont.systemFont(ofSize: fontSize, weight: .medium)
let textAttrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: textColor]
let labels = FEATURES.map { NSAttributedString(string: $0.label, attributes: textAttrs) }
let colWidth = (labels.map { $0.size().width }.max() ?? 0) + iconBox + iconTextGap + colGap
for (i, feature) in FEATURES.enumerated() {
  let cx = gridLeft + CGFloat(i % cols) * colWidth
  let cy = gridFirstCenter + CGFloat(i / cols) * rowPitch
  ctx.saveGState()
  ctx.translateBy(x: cx, y: cy - iconBox / 2)
  ctx.setStrokeColor(accent.cgColor)
  ctx.setFillColor(accent.cgColor)
  ctx.setLineWidth(2.2)
  ctx.setLineCap(.round)
  ctx.setLineJoin(.round)
  feature.icon(ctx)
  ctx.restoreGState()
  labels[i].draw(at: NSPoint(x: cx + iconBox + iconTextGap, y: cy - labels[i].size().height / 2))
}
let gridRight = gridLeft + CGFloat(cols) * colWidth - colGap
print("rows=\(rows) cols=\(cols) header bottom=\(newHeaderBottom) shift=\(shift) grid right edge=\(Int(gridRight))")
if gridRight > 1520 {
  FileHandle.standardError.write("warning: the grid goes past the right margin (1520)\n".data(using: .utf8)!)
}

let png = NSBitmapImageRep(cgImage: ctx.makeImage()!).representation(using: .png, properties: [:])!
try! png.write(to: URL(fileURLWithPath: args[2]))
