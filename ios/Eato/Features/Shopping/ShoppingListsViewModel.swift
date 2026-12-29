import Foundation
import Observation

@Observable
@MainActor
final class ShoppingListsViewModel {
    private(set) var lists: [ShoppingListDTO]?
    private(set) var loadError: String?
    var actionError: String?

    private let api: APIClient

    init(api: APIClient) { self.api = api }

    func load() async {
        do {
            lists = try await api.send(ShoppingListAPI.list)
            loadError = nil
        } catch {
            loadError = error.localizedDescription
        }
    }

    func setChecked(_ item: ShoppingListItemDTO, _ checked: Bool) async {
        await perform(ShoppingListAPI.setChecked(itemId: item.id, checked))
    }

    func delete(_ item: ShoppingListItemDTO) async {
        await perform(ShoppingListAPI.deleteItem(item.id))
    }

    func delete(_ list: ShoppingListDTO) async {
        await perform(ShoppingListAPI.delete(list.id))
    }

    /// Reloads after every change, so the screen shows what the server saved
    /// and picks up items Claude added in the meantime.
    private func perform(_ endpoint: Endpoint<SuccessResponse>) async {
        do {
            _ = try await api.send(endpoint)
        } catch {
            actionError = error.localizedDescription
        }
        await load()
    }
}
