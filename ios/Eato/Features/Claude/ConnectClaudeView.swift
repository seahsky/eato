import SwiftUI
import UIKit

struct ConnectClaudeView: View {
    @State private var didCopy: Bool = false

    private let connectorURL = AppConfig.claudeConnectorURL.absoluteString

    var body: some View {
        List {
            Section {
                Text(connectorURL)
                    .font(Typography.bodyMedium)
                    .textSelection(.enabled)
                Button(didCopy ? "Copied" : "Copy address", systemImage: didCopy ? "checkmark" : "doc.on.doc") {
                    UIPasteboard.general.string = connectorURL
                    didCopy = true
                }
            } header: {
                Text("Connector address")
            }

            Section {
                Text("1. On claude.ai, open Customize, then Connectors.")
                Text("2. Choose Add custom connector and paste the address.")
                Text("3. Sign in with the same account you use in Eato.")
                Text("4. Ask Claude to send a recipe or a shopping list to Eato.")
            } header: {
                Text("Set up")
            } footer: {
                Text("Claude can read your recipes and shopping lists, and add new ones. It cannot delete anything or see your food diary.")
            }
        }
        .navigationTitle("Connect Claude")
        .navigationBarTitleDisplayMode(.inline)
    }
}
