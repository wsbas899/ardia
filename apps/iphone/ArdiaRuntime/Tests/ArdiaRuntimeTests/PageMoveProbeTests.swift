import ArdiaLibrary
import ArdiaShell
import Foundation
import Network
import Testing
import WebKit
@testable import ArdiaRuntime
@testable import ArdiaWeb

final class ProbeServer {
  let listener: NWListener
  var held: [NWConnection] = []
  var latency = 0
  static let pages = [
    "/untitled": "<p>Untitled", "/titled": "<title>Article</title><p>Titled", "/next": "<title>Next</title><p>Next",
    "/ticking": "<title>Article</title><p>Titled<script>let n=0;setInterval(()=>{document.title='Article '+(++n)},1)</script>",
    "/loading": "<title>Loading</title><p>Loading<img src='/hang'>",
  ]

  init() async throws {
    listener = try NWListener(using: .tcp, on: .any)
    listener.newConnectionHandler = { [weak self] connection in
      MainActor.assumeIsolated { self?.serve(connection) }
    }
    listener.start(queue: .main)
    while (listener.port?.rawValue ?? 0) == 0 { try await Task.sleep(for: .milliseconds(5)) }
  }

  func url(_ path: String, _ host: String = "127.0.0.1") -> URL { URL(string: "http://\(host):\(listener.port!.rawValue)\(path)")! }

  func serve(_ connection: NWConnection) {
    held.append(connection)
    connection.start(queue: .main)
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, _ in
      MainActor.assumeIsolated {
        let path = String(decoding: data ?? Data(), as: UTF8.self).split(separator: " ").dropFirst().first.map(String.init) ?? ""
        guard let page = Self.pages[path] else { return }
        let reply = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: \(page.utf8.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n\(page)"
        let wait = self?.latency ?? 0
        Task {
          if wait > 0 { try? await Task.sleep(for: .milliseconds(wait)) }
          connection.send(content: Data(reply.utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
      }
    }
  }
}

@Suite("Probe", .serialized, .timeLimit(.minutes(4)))
struct PageMoveProbeTests {
  static func say(_ text: String) { Issue.record("PROBE \(text)") }
  static func dump(_ name: String) { for line in WebTab.probe { say("\(name) | \(line)") } }
  static func ownBack(_ view: WKWebView) { view.evaluateJavaScript("history.back(); 1") { _, _ in } }
  static func ask(_ tab: WebTab, _ view: WKWebView) {
    view.callAsyncJavaScript("return location.pathname", arguments: [:], in: nil, in: .defaultClient) { result in tab.note("ASKED \(result)") }
  }
  static func arm() {
    WebTab.probe = []
    WebTab.probeStart = ProcessInfo.processInfo.systemUptime
  }

  static func settle(_ view: WKWebView, _ path: String) async throws {
    for _ in 0..<500 where view.url?.path() != path || view.isLoading { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(60))
  }

  @Test(arguments: [100], [false])
  func moveDuringLoad(gap: Int, own: Bool) async throws {
    let server = try await ProbeServer()
    try await PageTitleCommitTests.browse(title: "") { runtime, tab, view, stored in
      let name = "A gap=\(gap) own=\(own)"
      view.load(URLRequest(url: server.url("/loading")))
      for _ in 0..<500 where stored() != [server.url("/loading").absoluteString, "Loading"] { try await Task.sleep(for: .milliseconds(10)) }
      Self.say("\(name) opened stored=\(stored()) loading=\(view.isLoading) failure=\(String(describing: tab.state.failure))")
      _ = try await view.evaluateJavaScript("history.pushState({}, '', '/moved'); 1")
      try await Task.sleep(for: .milliseconds(200))
      Self.say("\(name) pushed stored=\(stored()) loading=\(view.isLoading)")
      Self.arm()
      if own { Self.ownBack(view) } else { tab.goBack() }
      Task { Self.ask(tab, view) }
      if gap > 0 { try await Task.sleep(for: .milliseconds(gap)) }
      tab.note("OPEN NEXT")
      view.load(URLRequest(url: server.url("/next")))
      try await Self.settle(view, "/next")
      Self.dump(name)
      let visits = try await LiveLibrarySource(runtime: runtime, downloadsDirectory: nil, actions: .none).history(query: "")
      Self.say("\(name) RESULT visits=\(visits.map { ($0.url.components(separatedBy: "/").last ?? "") + ":" + $0.title })")
    }
  }

  @Test(arguments: [0, 120], ["/titled", "/ticking"])
  func reloadAfterBack(latency: Int, titled: String) async throws {
    let server = try await ProbeServer()
    for host in ["127.0.0.1", "localhost"] {
      try await PageTitleCommitTests.browse(title: "") { _, tab, view, stored in
        var dumped = 0
        for delay in [-1, 0, 2, 4, 6, 9, 12, 16, 25] {
          for round in 1...2 {
            let name = "B latency=\(latency) \(titled) host=\(host) delay=\(delay) round=\(round)"
            server.latency = 0
            view.load(URLRequest(url: server.url("/untitled", host)))
            try await Self.settle(view, "/untitled")
            view.load(URLRequest(url: server.url(titled)))
            try await Self.settle(view, titled)
            server.latency = latency
            Self.arm()
            tab.goBack()
            if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
            if delay >= 0 { tab.note("RELOAD"); tab.reload() }
            try await Task.sleep(for: .milliseconds(60))
            for _ in 0..<150 where view.isLoading { try await Task.sleep(for: .milliseconds(10)) }
            try await Task.sleep(for: .milliseconds(100))
            let saved = stored()
            let early = WebTab.probe.filter { $0.contains("SAVE") && $0.contains(" url=/untitled") && $0.contains("wkTitle=Article") }.count
            let wrong = saved.first?.hasSuffix("/untitled") == true && saved.last != ""
            Self.say("\(name) \(wrong ? "WRONG" : "ok") early=\(early) saved=\(saved) page=\(view.url?.path() ?? "nil"):\(view.title ?? "nil")")
            if wrong || early > 0, dumped < 2 { dumped += 1; for line in WebTab.probe.prefix(40) { Self.say("\(name) | \(line)") } }
          }
        }
      }
    }
  }
}
