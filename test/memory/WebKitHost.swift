import AppKit
import WebKit

// One synthetic tab in the system WebKit, with no Safari profile or visible window.
@MainActor
final class Host: NSObject, WKWebExtensionControllerDelegate, WKWebExtensionWindow, WKWebExtensionTab, WKNavigationDelegate {
    let controller = WKWebExtensionController(configuration: .nonPersistent())
    let site = URL(string: "https://admissions.campus.edu/challenge")!
    var view: WKWebView!

    func start(_ path: String?) async throws {
        controller.delegate = self
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.webExtensionController = controller
        config.preferences.inactiveSchedulingPolicy = .none
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1024, height: 768), configuration: config)
        view.navigationDelegate = self
        if let path {
            let ext = try await WKWebExtension(resourceBaseURL: URL(fileURLWithPath: path))
            let context = WKWebExtensionContext(for: ext)
            context.hasAccessToPrivateData = true
            for permission in ext.requestedPermissions {
                context.setPermissionStatus(.grantedExplicitly, for: permission)
            }
            context.setPermissionStatus(.grantedExplicitly, for: site)
            context.setPermissionStatus(.grantedExplicitly, for: URL(string: "http://127.0.0.1/")!)
            try controller.load(context)
            try await context.loadBackgroundContent()
        }
        view.loadSimulatedRequest(URLRequest(url: site), responseHTML: """
        <!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'">
        <main><h1>Sign in</h1><form></form></main>
        """)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { print("loaded") }

    func webExtensionController(_ controller: WKWebExtensionController, openWindowsFor context: WKWebExtensionContext) -> [any WKWebExtensionWindow] { [self] }
    func webExtensionController(_ controller: WKWebExtensionController, focusedWindowFor context: WKWebExtensionContext) -> (any WKWebExtensionWindow)? { self }
    func tabs(for context: WKWebExtensionContext) -> [any WKWebExtensionTab] { [self] }
    func activeTab(for context: WKWebExtensionContext) -> (any WKWebExtensionTab)? { self }
    func window(for context: WKWebExtensionContext) -> (any WKWebExtensionWindow)? { self }
    func webView(for context: WKWebExtensionContext) -> WKWebView? { view }

    func webExtensionController(_ controller: WKWebExtensionController, sendMessage message: Any,
                                toApplicationWithIdentifier app: String?, for context: WKWebExtensionContext,
                                replyHandler: @escaping (Any?, Error?) -> Void) {
        guard app == "com.ethan.quickfill", let request = message as? [String: Any],
              request["action"] as? String == "unlockForFill",
              request["host"] as? String == site.host else {
            replyHandler(["ok": false], nil)
            return
        }
        print("unlock")
        DispatchQueue.main.asyncAfter(deadline: .now() + (timing ? 0 : 1)) {
            replyHandler(["ok": true, "authorized": true], nil)
        }
    }

    var attempts = 0
    var timing = false

    func command(_ name: String) async throws {
        let code = String(format: "%06d", 35183 + attempts)
        switch name {
        case "form", "timed":
            attempts += 1
            timing = name == "timed"
            try await view.evaluateJavaScript("""
            if (\(timing)) {
                const start = performance.now();
                document.querySelector('form').onchange = () => window.fillMs = performance.now() - start;
            }
            document.querySelector('form').innerHTML = '<label>Verification code<input id="code" autocomplete="one-time-code" maxlength="6"></label>'
            """)
            print("form")
        case "control":
            try await view.evaluateJavaScript("""
            (() => {
                const input = document.querySelector('#code');
                input.focus();
                input.value = '\(code)';
                for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
                return true;
            })()
            """)
            print("control")
        case "check":
            let ok = try await view.evaluateJavaScript("document.querySelector('#code').value === '\(code)'")
            if ok as? Bool == true && timing {
                let ms = try await view.evaluateJavaScript("window.fillMs") as? Double
                print("filled", ms ?? -1)
            } else {
                print(ok as? Bool == true ? "filled" : "empty")
            }
        default:
            exit(1)
        }
    }
}

@main
struct Benchmark {
    @MainActor static func main() {
        setbuf(stdout, nil)
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let host = Host()
        Task {
            do {
                try await host.start(CommandLine.arguments.dropFirst().first)
                for try await line in FileHandle.standardInput.bytes.lines {
                    try await host.command(line)
                }
                exit(0)
            } catch {
                print(error)
                exit(1)
            }
        }
        app.run()
    }
}
