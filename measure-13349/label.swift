import AppKit

let argv = CommandLine.arguments
let width = Int(argv[2])!, height = 44
let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
NSColor(white: 0.12, alpha: 1).setFill()
NSRect(x: 0, y: 0, width: width, height: height).fill()
let look: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 22, weight: .semibold), .foregroundColor: NSColor.white]
("Before  " + argv[3] as NSString).draw(at: NSPoint(x: 16, y: 8), withAttributes: look)
("After  " + argv[3] as NSString).draw(at: NSPoint(x: width / 2 + 16, y: 8), withAttributes: look)
try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: argv[1]))
