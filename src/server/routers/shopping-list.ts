import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, insertMany, runBatch } from "@/db";
import { newId } from "@/db/id";
import { shoppingListItems, shoppingLists } from "@/db/schema";
import { router, protectedProcedure } from "../trpc";

const MAX_ITEMS_PER_LIST = 200;

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, "Not a valid ID");

export const shoppingItemInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  quantity: z.string().trim().min(1).max(50).optional(),
});

const shoppingItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.string().nullable(),
  checked: z.boolean(),
  sortOrder: z.number(),
});

const shoppingListSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.date(),
  updatedAt: z.date(),
  items: z.array(shoppingItemSchema),
});


const listNotFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "Shopping list not found" });
const itemNotFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "Shopping list item not found" });

const withItems = { items: { orderBy: asc(shoppingListItems.sortOrder) } };

async function findOwnList(userId: string, id: string) {
  const list = await db.query.shoppingLists.findFirst({
    where: and(eq(shoppingLists.id, id), eq(shoppingLists.userId, userId)),
    with: withItems,
  });
  if (!list) throw listNotFound();
  return list;
}

const isOwnItem = (userId: string, itemId: string) =>
  and(
    eq(shoppingListItems.id, itemId),
    inArray(
      shoppingListItems.listId,
      db.select({ id: shoppingLists.id }).from(shoppingLists).where(eq(shoppingLists.userId, userId))
    )
  );

export const shoppingListRouter = router({
  list: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/shopping-lists" } })
    .input(z.void())
    .output(z.array(shoppingListSchema))
    .query(({ ctx }) =>
      ctx.db.query.shoppingLists.findMany({
        where: eq(shoppingLists.userId, ctx.user.id),
        with: withItems,
        orderBy: desc(shoppingLists.createdAt),
      })
    ),

  create: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/shopping-lists" } })
    .input(
      z.object({
        name: z.string().trim().min(1).max(200),
        items: z.array(shoppingItemInputSchema).min(1).max(MAX_ITEMS_PER_LIST),
      })
    )
    .output(shoppingListSchema)
    .mutation(async ({ ctx, input }) => {
      const listId = newId();
      await runBatch([
        ctx.db
          .insert(shoppingLists)
          .values({ id: listId, userId: ctx.user.id, name: input.name }),
        ...insertMany(
          shoppingListItems,
          input.items.map((item, sortOrder) => ({ ...item, listId, sortOrder }))
        ),
      ]);
      return findOwnList(ctx.user.id, listId);
    }),

  addItems: protectedProcedure
    .meta({ openapi: { method: "POST", path: "/shopping-lists/{listId}/items" } })
    .input(
      z.object({
        listId: objectId,
        items: z.array(shoppingItemInputSchema).min(1).max(MAX_ITEMS_PER_LIST),
      })
    )
    .output(shoppingListSchema)
    .mutation(async ({ ctx, input }) => {
      const list = await findOwnList(ctx.user.id, input.listId);
      if (list.items.length + input.items.length > MAX_ITEMS_PER_LIST) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `A shopping list can hold ${MAX_ITEMS_PER_LIST} items at most`,
        });
      }

      const firstSortOrder = (list.items.at(-1)?.sortOrder ?? -1) + 1;
      await runBatch([
        ctx.db
          .update(shoppingLists)
          .set({ updatedAt: new Date() })
          .where(eq(shoppingLists.id, list.id)),
        ...insertMany(
          shoppingListItems,
          input.items.map((item, index) => ({
            ...item,
            listId: list.id,
            sortOrder: firstSortOrder + index,
          }))
        ),
      ]);
      return findOwnList(ctx.user.id, list.id);
    }),

  setItemChecked: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/shopping-lists/items/{itemId}/checked" } })
    .input(z.object({ itemId: objectId, checked: z.boolean() }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { meta } = await ctx.db
        .update(shoppingListItems)
        .set({ checked: input.checked })
        .where(isOwnItem(ctx.user.id, input.itemId));
      if (meta.changes === 0) throw itemNotFound();
      return { success: true };
    }),

  deleteItem: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/shopping-lists/items/{itemId}" } })
    .input(z.object({ itemId: objectId }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { meta } = await ctx.db
        .delete(shoppingListItems)
        .where(isOwnItem(ctx.user.id, input.itemId));
      if (meta.changes === 0) throw itemNotFound();
      return { success: true };
    }),

  delete: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/shopping-lists/{listId}" } })
    .input(z.object({ listId: objectId }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { meta } = await ctx.db
        .delete(shoppingLists)
        .where(and(eq(shoppingLists.id, input.listId), eq(shoppingLists.userId, ctx.user.id)));
      if (meta.changes === 0) throw listNotFound();
      return { success: true };
    }),
});
