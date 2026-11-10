import Cocoa

let supportURL = URL(string: "https://aayy-dev.github.io/gh-release-finder/support/")!

@main
class AppDelegate: NSObject, NSApplicationDelegate {

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
        return true
    }

    @IBAction func showSupport(_ sender: Any?) {
        NSWorkspace.shared.open(supportURL)
    }

}
