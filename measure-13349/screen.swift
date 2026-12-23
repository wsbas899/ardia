import AppKit

let want = (Int(CommandLine.arguments[1])!, Int(CommandLine.arguments[2])!)
let display = CGMainDisplayID()
let modes = CGDisplayCopyAllDisplayModes(display, nil) as? [CGDisplayMode] ?? []
guard let mode = modes.first(where: { $0.width == want.0 && $0.height == want.1 }) else { print("no such mode"); exit(1) }
var config: CGDisplayConfigRef?
CGBeginDisplayConfiguration(&config)
CGConfigureDisplayWithDisplayMode(config, display, mode, nil)
let answer = CGCompleteDisplayConfiguration(config, .forSession)
print("display change", answer.rawValue)
for name in ["AXInterfaceReduceMotionStatusDidChange", "AXInterfaceReduceTransparencyStatusDidChange", "com.apple.accessibility.api"] {
    DistributedNotificationCenter.default().postNotificationName(Notification.Name(name), object: nil, userInfo: nil, deliverImmediately: true)
}
RunLoop.main.run(until: Date().addingTimeInterval(1))
exit(answer == .success ? 0 : 1)
