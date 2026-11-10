import SafariServices

// Required by the Safari web extension target. The extension doesn't use
// native messaging, so any request is completed without a reply.
class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        context.completeRequest(returningItems: nil, completionHandler: nil)
    }

}
