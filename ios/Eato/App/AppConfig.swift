import Foundation

enum AppConfig {
    static let apiBaseURL: URL = {
        guard
            let value = Bundle.main.object(forInfoDictionaryKey: "EatoAPIBaseURL") as? String,
            let url = URL(string: value)
        else {
            preconditionFailure("EatoAPIBaseURL missing from Info.plist — check xcconfig")
        }
        return url
    }()

    /// The address people paste into Claude. The backend serves it at `/mcp`, outside `/api/rest`.
    static let claudeConnectorURL: URL = {
        guard let url = URL(string: "/mcp", relativeTo: apiBaseURL)?.absoluteURL else {
            preconditionFailure("EatoAPIBaseURL cannot form the Claude connector URL")
        }
        return url
    }()

    static let clerkPublishableKey: String = {
        guard
            let value = Bundle.main.object(forInfoDictionaryKey: "EatoClerkPublishableKey") as? String,
            !value.isEmpty
        else {
            preconditionFailure("EatoClerkPublishableKey missing — set CLERK_PUBLISHABLE_KEY in Config/Local.xcconfig")
        }
        return value
    }()

    static let apiKey: String = {
        guard
            let value = Bundle.main.object(forInfoDictionaryKey: "EatoAPIKey") as? String,
            !value.isEmpty,
            !value.hasPrefix("REPLACE_ME")
        else {
            preconditionFailure("EatoAPIKey missing — set API_KEY in Config/Local.xcconfig")
        }
        return value
    }()
}
