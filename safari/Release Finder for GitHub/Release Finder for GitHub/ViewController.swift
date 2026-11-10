import Cocoa
import SafariServices
import WebKit

// The extension's bundle identifier is always the app's plus ".Extension".
let extensionBundleIdentifier = Bundle.main.bundleIdentifier! + ".Extension"

class ViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {

    @IBOutlet var webView: WKWebView!

    override func viewDidLoad() {
        super.viewDidLoad()

        self.webView.navigationDelegate = self

        self.webView.configuration.userContentController.add(self, name: "controller")

        self.webView.loadFileURL(Bundle.main.url(forResource: "Main", withExtension: "html")!, allowingReadAccessTo: Bundle.main.resourceURL!)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let useSettingsInsteadOfPreferences: Bool
        if #available(macOS 13, *) {
            useSettingsInsteadOfPreferences = true
        } else {
            useSettingsInsteadOfPreferences = false
        }

        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { (state, error) in
            // If the state can't be read, the page still explains how to turn the extension on.
            let enabled = error == nil ? state.map { String($0.isEnabled) } ?? "null" : "null"
            DispatchQueue.main.async {
                webView.evaluateJavaScript("show(\(enabled), \(useSettingsInsteadOfPreferences))")
            }
        }
    }

    // Links on the page (help, privacy policy, source) open in the default browser.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url, url.scheme == "https" {
            NSWorkspace.shared.open(url)
            return .cancel
        }
        return .allow
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? String, body == "open-preferences" else {
            return
        }

        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { _ in
            DispatchQueue.main.async {
                NSApplication.shared.terminate(nil)
            }
        }
    }

}
