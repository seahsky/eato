import XCTest
@testable import Eato

/// Payloads copied from the backend's responses.
final class ClaudeImportDecodingTests: XCTestCase {
    func test_recipesList_decodesWithoutPartnerRecipes() throws {
        let json = #"""
        {"userRecipes":[{"id":"r1","userId":"u1","name":"Tomato pasta","description":null,"imageUrl":null,
        "yieldWeight":500,"yieldUnit":"g","caloriesPer100g":158,"proteinPer100g":5.7,"carbsPer100g":31,
        "fatPer100g":0.9,"fiberPer100g":0,"instructions":["Boil pasta"],"createdAt":"2026-12-29T00:35:50.775Z",
        "updatedAt":"2026-12-29T00:35:50.793Z","ingredients":[]}]}
        """#
        let list = try JSONDecoder.eato.decode(RecipesListDTO.self, from: Data(json.utf8))
        XCTAssertEqual(list.userRecipes.first?.instructions, ["Boil pasta"])
    }

    func test_shoppingLists_decodeItemWithoutQuantity() throws {
        let json = #"""
        [{"id":"l1","name":"Weekly","createdAt":"2026-12-29T00:35:50.775Z","updatedAt":"2026-12-29T00:35:50.793Z",
        "items":[{"id":"i1","name":"Pasta","quantity":"2 packs","checked":false,"sortOrder":0},
        {"id":"i2","name":"Basil","quantity":null,"checked":true,"sortOrder":1}]}]
        """#
        let lists = try JSONDecoder.eato.decode([ShoppingListDTO].self, from: Data(json.utf8))
        XCTAssertEqual(lists.first?.items.map(\.quantity), ["2 packs", nil])
        XCTAssertEqual(lists.first?.items.map(\.checked), [false, true])
    }
}
