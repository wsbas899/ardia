import AppKit
import AVFoundation
import ScreenCaptureKit

struct Problem: Error { let reason: String }

final class Frames: NSObject, SCStreamOutput, @unchecked Sendable {
    let queue = DispatchQueue(label: "w2.capture")
    let raw: FileHandle
    let scale: Int
    let width: Int
    let height: Int
    var rows: [[String: Any]] = []
    var writer: AVAssetWriter?
    var input: AVAssetWriterInput?
    var opened = false
    var lost = 0
    var parts: [(String, CGRect)] = []

    init(directory: URL, width: Int, height: Int, scale: Int, movie: Bool) throws {
        self.width = width
        self.height = height
        self.scale = scale
        let file = directory.appendingPathComponent("frames.bin")
        FileManager.default.createFile(atPath: file.path, contents: nil)
        raw = try FileHandle(forWritingTo: file)
        let points = CGFloat(width / scale)
        parts = [("top", CGRect(x: 0, y: 0, width: 280, height: 60)), ("list", CGRect(x: 0, y: 200, width: 230, height: 90)), ("strip", CGRect(x: 0, y: 520, width: points, height: 1))]
        if movie {
            let made = try AVAssetWriter(outputURL: directory.appendingPathComponent("window.mov"), fileType: .mov)
            let into = AVAssetWriterInput(mediaType: .video, outputSettings: [
                AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
                AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 30_000_000, AVVideoExpectedSourceFrameRateKey: 60],
            ])
            into.expectsMediaDataInRealTime = true
            into.mediaTimeScale = 60000
            made.add(into)
            guard made.startWriting() else { throw made.error ?? Problem(reason: "the encoder didn't start") }
            writer = made
            input = into
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, buffer.isValid, let image = buffer.imageBuffer,
              let info = (CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
              let status = info[.status] as? Int, status == SCFrameStatus.complete.rawValue else { return }
        let time = buffer.presentationTimeStamp
        let epoch = Date().timeIntervalSince1970 - CMClockGetTime(CMClockGetHostTimeClock()).seconds
        CVPixelBufferLockBaseAddress(image, .readOnly)
        let stride = CVPixelBufferGetBytesPerRow(image)
        let base = CVPixelBufferGetBaseAddress(image)!
        var data = Data()
        for (_, part) in parts {
            let x = Int(part.minX) * scale, w = min(Int(part.width) * scale, width - x)
            let first = Int(part.minY) * scale, count = part.height == 1 ? 1 : Int(part.height) * scale
            for y in first..<(first + count) { data.append(Data(bytes: base + y * stride + x * 4, count: w * 4)) }
        }
        CVPixelBufferUnlockBaseAddress(image, .readOnly)
        raw.write(data)
        rows.append(["t": (epoch + time.seconds) * 1000, "host": time.seconds * 1000, "bytes": data.count])
        if let writer, let input {
            if !opened { writer.startSession(atSourceTime: time); opened = true }
            if !input.isReadyForMoreMediaData || !input.append(buffer) { lost += 1 }
        }
        if rows.count == 1 { FileHandle.standardOutput.write(Data("ready\n".utf8)) }
    }

    func finish(directory: URL) async throws {
        queue.sync { input?.markAsFinished() }
        if let writer {
            await writer.finishWriting()
            guard writer.status == .completed else { throw writer.error ?? Problem(reason: "the encoder failed") }
        }
        try raw.close()
        let sizes = parts.map { part -> [String: Any] in
            ["name": part.0, "w": min(Int(part.1.width) * scale, width), "h": part.1.height == 1 ? 1 : Int(part.1.height) * scale]
        }
        let all: [String: Any] = ["scale": scale, "width": width, "height": height, "parts": sizes, "lost": lost, "frames": rows]
        try JSONSerialization.data(withJSONObject: all).write(to: directory.appendingPathComponent("frames.json"))
    }
}

@main
struct Record {
    @MainActor static func main() async throws {
        alarm(300)
        NSApplication.shared.setActivationPolicy(.prohibited)
        let argv = CommandLine.arguments
        guard argv.count == 4, let pid = Int32(argv[1]) else { throw Problem(reason: "usage: rec <pid> <folder> movie|raw") }
        guard CGPreflightScreenCaptureAccess() else { throw Problem(reason: "no screen recording permission") }
        let directory = URL(fileURLWithPath: argv[2], isDirectory: true)
        let listing = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let mine = listing.windows.filter { $0.owningApplication?.processID == pid && $0.frame.width >= 600 && $0.frame.height >= 400 }
        guard let window = mine.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else { throw Problem(reason: "no window") }
        guard let display = listing.displays.first(where: { $0.frame.contains(window.frame) }) else { throw Problem(reason: "the window isn't wholly on one display") }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let scale = Int(filter.pointPixelScale.rounded())
        let configuration = SCStreamConfiguration()
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 120)
        configuration.queueDepth = 8
        configuration.showsCursor = false
        configuration.sourceRect = window.frame.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
        configuration.scalesToFit = false
        configuration.captureResolution = .best
        configuration.width = Int(window.frame.width) * scale / 2 * 2
        configuration.height = Int(window.frame.height) * scale / 2 * 2
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.colorSpaceName = CGColorSpace.sRGB
        let frames = try Frames(directory: directory, width: configuration.width, height: configuration.height, scale: scale, movie: argv[3] == "movie")
        let stream = SCStream(filter: filter, configuration: configuration, delegate: nil)
        try stream.addStreamOutput(frames, type: .screen, sampleHandlerQueue: frames.queue)
        try await stream.startCapture()
        _ = await Task.detached { readLine() }.value
        try await stream.stopCapture()
        try await frames.finish(directory: directory)
    }
}
