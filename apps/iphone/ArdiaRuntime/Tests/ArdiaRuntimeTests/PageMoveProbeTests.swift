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
  static let pages = [
    "/untitled": "<p>Untitled", "/titled": "<title>Article</title><p>Titled", "/next": "<title>Next</title><p>Next",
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

  func url(_ path: String) -> URL { URL(string: "http://127.0.0.1:\(listener.port!.rawValue)\(path)")! }

  func serve(_ connection: NWConnection) {
    held.append(connection)
    connection.start(queue: .main)
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, _ in
      MainActor.assumeIsolated {
        let path = String(decoding: data ?? Data(), as: UTF8.self).split(separator: " ").dropFirst().first.map(String.init) ?? ""
        guard let page = Self.pages[path] else { return }
        let reply = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: \(page.utf8.count)\r\nConnection: close\r\n\r\n\(page)"
        connection.send(content: Data(reply.utf8), completion: .contentProcessed { _ in connection.cancel() })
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

  @Test(arguments: [0, 100], [false, true])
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

  @Test func reloadAfterBack() async throws {
    let server = try await ProbeServer()
    var shown = 0
    for delay in [0, 1, 2, 4, 6, 8, 10, 12, 15, 20, 30, -1] {
      for round in 1...3 {
        try await PageTitleCommitTests.browse(title: "") { _, tab, view, stored in
          view.load(URLRequest(url: server.url("/untitled")))
          try await Self.settle(view, "/untitled")
          view.load(URLRequest(url: server.url("/titled")))
          try await Self.settle(view, "/titled")
          Self.arm()
          tab.goBack()
          if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
          if delay >= 0 { tab.note("RELOAD"); tab.reload() }
          try await Task.sleep(for: .milliseconds(100))
          for _ in 0..<300 where view.isLoading { try await Task.sleep(for: .milliseconds(10)) }
          try await Task.sleep(for: .milliseconds(150))
          let saved = stored()
          let wrong = saved.first?.hasSuffix("/untitled") == true && saved.last != "" || saved.first?.hasSuffix("/titled") == true && saved.last != "Article"
          Self.say("B delay=\(delay) round=\(round) \(wrong ? "WRONG" : "ok") saved=\(saved) page=\(view.url?.path() ?? "nil"):\(view.title ?? "nil") state=\(tab.state.title)")
          if wrong, shown < 4 || !WebTab.probe.contains(where: { $0.contains("SAVE") }) { shown += 1; Self.dump("B delay=\(delay) round=\(round)") }
        }
      }
    }
  }
}
