import Foundation

struct ShoppingListItemDTO: Decodable, Sendable, Identifiable, Equatable {
    let id: String
    let name: String
    let quantity: String?
    let checked: Bool
    let sortOrder: Int
}

struct ShoppingListDTO: Decodable, Sendable, Identifiable, Equatable {
    let id: String
    let name: String
    let createdAt: Date
    let updatedAt: Date
    let items: [ShoppingListItemDTO]
}

struct SetItemCheckedRequest: Encodable, Sendable {
    let checked: Bool
}
