import AppKit
import CoreGraphics
import Metal
import ApplicationServices

_ = NSApplication.shared
var row: [String: Any] = [:]
if let device = MTLCreateSystemDefaultDevice() {
    row["gpu"] = device.name
    row["gpuWorkingSetMB"] = Int(device.recommendedMaxWorkingSetSize >> 20)
    row["apple5"] = device.supportsFamily(.apple5)
    row["apple7"] = device.supportsFamily(.apple7)
    row["mac2"] = device.supportsFamily(.mac2)
} else {
    row["gpu"] = "none"
}
row["screens"] = NSScreen.screens.map { screen -> [String: Any] in
    ["frame": NSStringFromRect(screen.frame), "scale": screen.backingScaleFactor, "maxFPS": screen.maximumFramesPerSecond]
}
if let mode = CGDisplayCopyDisplayMode(CGMainDisplayID()) {
    row["modeHz"] = mode.refreshRate
    row["modePixels"] = "\(mode.pixelWidth)x\(mode.pixelHeight)"
}
let every = CGDisplayCopyAllDisplayModes(CGMainDisplayID(), [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary) as? [CGDisplayMode] ?? []
row["modes"] = every.map { "\($0.width)x\($0.height) pixels \($0.pixelWidth)x\($0.pixelHeight) @\($0.refreshRate)" }
row["screenRecording"] = CGPreflightScreenCaptureAccess()
row["accessibility"] = AXIsProcessTrusted()
row["reduceMotion"] = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
row["reduceTransparency"] = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
row["hasGlass"] = NSClassFromString("NSGlassEffectView") != nil
let data = try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys, .prettyPrinted])
FileHandle.standardOutput.write(data + Data([10]))
