import Cocoa
import SafariServices
import WebKit

private let extensionID = "com.ethan.quickfill.Extension"

class ViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {
  @IBOutlet var webView: WKWebView!
  private let page = Bundle.main.url(forResource: "Main", withExtension: "html")!

  override func viewDidLoad() {
    super.viewDidLoad()
    webView.navigationDelegate = self
    webView.configuration.userContentController.add(self, name: "controller")
    webView.loadFileURL(page, allowingReadAccessTo: Bundle.main.resourceURL!)
    NotificationCenter.default.addObserver(
      self, selector: #selector(refresh), name: NSApplication.didBecomeActiveNotification,
      object: nil)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { refresh() }
  @objc private func refresh() {
    guard webView.url?.standardizedFileURL == page.standardizedFileURL else { return }
    SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionID) { state, _ in
      DispatchQueue.main.async {
        self.webView.callAsyncJavaScript(
          "show(enabled)", arguments: ["enabled": state?.isEnabled == true], in: nil, in: .page)
      }
    }
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame,
      message.frameInfo.request.url?.standardizedFileURL == page.standardizedFileURL,
      message.body as? String == "setup"
    else { return }

    SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionID) { error in
      if error != nil {
        DispatchQueue.main.async { self.webView.evaluateJavaScript("safariSettingsFailed()") }
      }
    }
  }
}
