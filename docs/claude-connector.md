# Claude connector

Eato has a remote MCP server at `/mcp`.
People add it to Claude as a custom connector, sign in with their Eato account, and ask Claude to send recipes and shopping lists.

## Server setup (once)

1. Set `MCP_RESOURCE_URL` on the backend to the public address, for example `https://your-host/mcp`. It must use HTTPS on port 443.
2. In the Clerk dashboard, open **Agents > MCP servers**, choose **Add MCP server**, and enter the same address. This makes Clerk put the address in the token's `aud` claim, which Eato checks.
3. In the same place, turn on **Allow public clients to connect**, so that Claude can register itself.
4. Run `npm run prisma:push` to create the shopping list collections and indexes.

## Connect Claude

1. On claude.ai, open **Customize > Connectors** and choose **Add custom connector**.
2. Paste the `/mcp` address and sign in with the account you use in Eato.

## Tools

| Tool | Effect |
|---|---|
| `search_foods` | Reads nutrition per 100 g from the food database |
| `list_recipes`, `get_recipe` | Read saved recipes |
| `add_recipe` | Adds a recipe |
| `list_shopping_lists` | Reads shopping lists |
| `create_shopping_list`, `add_shopping_list_items` | Add a list, or items to a list |

No tool can change or delete existing data.
