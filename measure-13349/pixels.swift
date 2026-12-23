import AppKit

func load(_ path: String) -> (Int, Int, [UInt8]) {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        fatalError("can't read \(path)")
    }
    var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let context = CGContext(data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return (image.width, image.height, bytes)
}

let argv = CommandLine.arguments
let (w, h, a) = load(argv[1])
let (w2, h2, b) = load(argv[2])
guard w == w2, h == h2 else {
    print("{\"size\":\"\(w)x\(h) against \(w2)x\(h2)\"}")
    exit(0)
}
let scale = Int(argv[3])!
let areas: [(String, Int, Int, Int, Int)] = [("buttons", 0, 0, 80, 44), ("sidebar", 0, 0, 240, h / scale), ("window", 0, 0, w / scale, h / scale)]
var row: [String: Any] = ["size": "\(w)x\(h)"]
for (name, x, y, aw, ah) in areas {
    var count = 0, most = 0, over8 = 0
    var box = [Int.max, Int.max, -1, -1]
    for py in (y * scale)..<min(h, (y + ah) * scale) {
        for px in (x * scale)..<min(w, (x + aw) * scale) {
            let i = (py * w + px) * 4
            let d = max(abs(Int(a[i]) - Int(b[i])), abs(Int(a[i + 1]) - Int(b[i + 1])), abs(Int(a[i + 2]) - Int(b[i + 2])), abs(Int(a[i + 3]) - Int(b[i + 3])))
            if d > 0 {
                count += 1
                if d > 8 { over8 += 1 }
                most = max(most, d)
                box = [min(box[0], px), min(box[1], py), max(box[2], px), max(box[3], py)]
            }
        }
    }
    row[name] = ["different": count, "over8": over8, "most": most, "box": count > 0 ? box : []] as [String: Any]
}
print(String(data: try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]), encoding: .utf8)!)
