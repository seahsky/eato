import Foundation

enum ShoppingListAPI {
    static var list: Endpoint<[ShoppingListDTO]> { .get("shopping-lists") }

    static func setChecked(itemId: String, _ checked: Bool) -> Endpoint<SuccessResponse> {
        .put("shopping-lists/items/\(itemId)/checked", body: SetItemCheckedRequest(checked: checked))
    }

    static func deleteItem(_ itemId: String) -> Endpoint<SuccessResponse> {
        .init(method: .delete, path: "shopping-lists/items/\(itemId)")
    }

    static func delete(_ listId: String) -> Endpoint<SuccessResponse> {
        .init(method: .delete, path: "shopping-lists/\(listId)")
    }
}
