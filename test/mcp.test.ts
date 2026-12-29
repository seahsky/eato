import { expect, test } from "vitest";
import { request, signToken, signUp } from "./helpers";

const connect = async (clerkId: string, claims: object = {}) => {
  const token = await signToken(
    { sub: clerkId, aud: "https://eato.test/mcp", client_id: "claude", scope: "profile", jti: "1", ...claims },
    { typ: "at+jwt" }
  );
  return (method: string, params: object = {}) =>
    request("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
};

async function callTool(rpc: Awaited<ReturnType<typeof connect>>, name: string, args: object = {}) {
  const response = await rpc("tools/call", { name, arguments: args });
  const text = await response.text();
  const json = text.startsWith("{") ? text : (text.match(/^data: (.+)$/m)?.[1] ?? "{}");
  const { result } = JSON.parse(json);
  return { isError: result.isError, value: result.content[0].text as string };
}

test("signing in starts with a 401 that leads to the metadata", async () => {
  const response = await request("/mcp", { method: "POST", body: "{}" });
  expect(response.status).toBe(401);
  const metadataUrl = "https://eato.test/.well-known/oauth-protected-resource/mcp";
  expect(response.headers.get("www-authenticate")).toContain(metadataUrl);

  const metadata = await (await request(new URL(metadataUrl).pathname)).json();
  expect(metadata).toMatchObject({
    resource: "https://eato.test/mcp",
    authorization_servers: ["https://clerk.example.com"],
  });
});

test("tokens for another server, or without the scope, are refused", async () => {
  const { clerkId } = await signUp();
  const elsewhere = await connect(clerkId, { aud: "https://other.test/mcp" });
  expect((await elsewhere("tools/list")).status).toBe(401);
  const unscoped = await connect(clerkId, { scope: "email" });
  expect((await unscoped("tools/list")).status).toBe(403);
});

test("Claude can add recipes and shopping lists that the app then shows", async () => {
  const user = await signUp();
  const rpc = await connect(user.clerkId);

  const recipe = await callTool(rpc, "add_recipe", {
    name: "Soup",
    ingredients: [
      { name: "Leek", quantity: 300, unit: "g", caloriesPer100g: 60, proteinPer100g: 1, carbsPer100g: 14, fatPer100g: 0 },
    ],
    instructions: ["Boil"],
  });
  expect(recipe.isError).toBeFalsy();
  expect((await user.api("GET", "/recipes")).body.userRecipes).toMatchObject([
    { name: "Soup", yieldWeight: 300, caloriesPer100g: 60 },
  ]);
  const { recipes } = JSON.parse((await callTool(rpc, "list_recipes")).value);
  const read = await callTool(rpc, "get_recipe", { recipeId: recipes[0].id });
  expect(JSON.parse(read.value).instructions).toEqual(["Boil"]);

  await callTool(rpc, "create_shopping_list", { name: "Week 1", items: [{ name: "Leeks" }] });
  const [list] = JSON.parse((await callTool(rpc, "list_shopping_lists")).value).shoppingLists;
  await callTool(rpc, "add_shopping_list_items", { listId: list.id, items: [{ name: "Milk" }] });
  const [shown] = (await user.api("GET", "/shopping-lists")).body;
  expect(shown.items.map((item: { name: string }) => item.name)).toEqual(["Leeks", "Milk"]);
});

test("someone without an Eato account gets a clear answer", async () => {
  const rpc = await connect("user_unknown");
  const { isError, value } = await callTool(rpc, "list_recipes");
  expect(isError).toBe(true);
  expect(value).toContain("Sign in to the Eato app first");
});
