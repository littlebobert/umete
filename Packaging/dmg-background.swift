// Draws the disk image window's background: Umete, an arrow, and Applications sitting
// in a form field to fill in, on the paper of the App Store screenshots. The bottom
// 30 pt stay empty: Finder's status bar covers them when the person has it turned on.
// Run by scripts/make-dmg.sh; the layout points here must match
// Packaging/dmg-settings.py.
//
//   swift Packaging/dmg-background.swift <output-1x.png> <output-2x.png>

import AppKit
import CoreText

let width: CGFloat = 640
let height: CGFloat = 400
// Icon centres, in Finder's top-left coordinates (as in dmg-settings.py).
let appCentre = CGPoint(x: 170, y: 158)
let applicationsCentre = CGPoint(x: 470, y: 158)
let iconSize: CGFloat = 128
// The field Applications sits in, with room for Finder's file name below the icon.
let field = CGRect(x: 376, y: 72, width: 188, height: 194)

func colour(_ hex: Int, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
}

let paper = colour(0xF5F1E9)
let ink = colour(0x28251F)
let muted = colour(0x6B655A)
let green = colour(0x61713F)

func roundedRect(_ rect: CGRect, _ radius: CGFloat) -> CGPath {
    CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
}

func render(scale: CGFloat, to path: String) throws {
    guard let context = CGContext(
        data: nil, width: Int(width * scale), height: Int(height * scale), bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { throw CocoaError(.fileWriteUnknown) }
    // Draw in Finder's coordinates: origin top left, y down.
    context.scaleBy(x: scale, y: scale)
    context.translateBy(x: 0, y: height)
    context.scaleBy(x: 1, y: -1)

    context.setFillColor(paper)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))

    // The field to fill in: white, with the green ring of a field that's selected.
    context.saveGState()
    context.setShadow(offset: .zero, blur: 16 * scale, color: colour(0x61713F, 0.28))
    context.addPath(roundedRect(field, 18))
    context.setFillColor(colour(0xFFFFFF))
    context.fillPath()
    context.restoreGState()
    context.addPath(roundedRect(field, 18))
    context.setStrokeColor(green)
    context.setLineWidth(2.5)
    context.strokePath()

    // The arrow: a rounded shaft and a solid head, from the app to the field.
    let shaftStart = appCentre.x + iconSize / 2 + 24
    let headTip = field.minX - 18
    let headLength: CGFloat = 24, headHalfHeight: CGFloat = 18, shaft: CGFloat = 9
    context.setFillColor(green)
    context.addPath(roundedRect(CGRect(x: shaftStart, y: appCentre.y - shaft / 2,
                                       width: headTip - headLength - shaftStart + 4, height: shaft), shaft / 2))
    context.fillPath()
    let head = CGMutablePath()
    head.move(to: CGPoint(x: headTip, y: appCentre.y))
    head.addLine(to: CGPoint(x: headTip - headLength, y: appCentre.y - headHalfHeight))
    head.addLine(to: CGPoint(x: headTip - headLength, y: appCentre.y + headHalfHeight))
    head.closeSubpath()
    context.addPath(head)
    context.setLineJoin(.round)
    context.setLineWidth(4)
    context.setStrokeColor(green)
    context.drawPath(using: .fillStroke)

    // Safari may not find the extension until the app has been opened from Applications.
    draw("Drag Umete to Applications, then open it there",
         font: .systemFont(ofSize: 17, weight: .medium), colour: ink, centreY: 312, in: context)
    draw("UmeteをApplicationsにドラッグし、そこから開いてください",
         font: .systemFont(ofSize: 13), colour: muted, centreY: 338, in: context)

    guard let image = context.makeImage() else { throw CocoaError(.fileWriteUnknown) }
    let bitmap = NSBitmapImageRep(cgImage: image)
    bitmap.size = NSSize(width: width, height: height)
    try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

func draw(_ text: String, font: NSFont, colour: CGColor, centreY: CGFloat, in context: CGContext) {
    let line = CTLineCreateWithAttributedString(NSAttributedString(
        string: text, attributes: [.font: font, .foregroundColor: NSColor(cgColor: colour)!]))
    var ascent: CGFloat = 0, descent: CGFloat = 0
    let lineWidth = CTLineGetTypographicBounds(line, &ascent, &descent, nil)
    context.saveGState()
    // Core Text draws upright in y-up space; flip back around the baseline.
    context.translateBy(x: (width - lineWidth) / 2, y: centreY + (ascent - descent) / 2)
    context.scaleBy(x: 1, y: -1)
    context.textPosition = .zero
    CTLineDraw(line, context)
    context.restoreGState()
}

let arguments = CommandLine.arguments
guard arguments.count == 3 else {
    FileHandle.standardError.write(Data("usage: dmg-background.swift <1x.png> <2x.png>\n".utf8))
    exit(1)
}
try render(scale: 1, to: arguments[1])
try render(scale: 2, to: arguments[2])
