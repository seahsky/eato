import { z } from "zod";
import { TRPCError } from "@trpc/server";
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

const withItems = { items: { orderBy: { sortOrder: "asc" as const } } };

const listNotFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "Shopping list not found" });
const itemNotFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "Shopping list item not found" });

export const shoppingListRouter = router({
  list: protectedProcedure
    .meta({ openapi: { method: "GET", path: "/shopping-lists" } })
    .input(z.void())
    .output(z.array(shoppingListSchema))
    .query(({ ctx }) =>
      ctx.prisma.shoppingList.findMany({
        where: { userId: ctx.user.id },
        include: withItems,
        orderBy: { createdAt: "desc" },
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
    .mutation(({ ctx, input }) =>
      ctx.prisma.shoppingList.create({
        data: {
          userId: ctx.user.id,
          name: input.name,
          items: {
            create: input.items.map((item, sortOrder) => ({ ...item, sortOrder })),
          },
        },
        include: withItems,
      })
    ),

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
      const list = await ctx.prisma.shoppingList.findFirst({
        where: { id: input.listId, userId: ctx.user.id },
        include: withItems,
      });
      if (!list) throw listNotFound();
      if (list.items.length + input.items.length > MAX_ITEMS_PER_LIST) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `A shopping list can hold ${MAX_ITEMS_PER_LIST} items at most`,
        });
      }

      const firstSortOrder = (list.items.at(-1)?.sortOrder ?? -1) + 1;
      return ctx.prisma.shoppingList.update({
        where: { id: list.id },
        data: {
          // A nested create alone does not touch the parent's @updatedAt.
          updatedAt: new Date(),
          items: {
            create: input.items.map((item, index) => ({
              ...item,
              sortOrder: firstSortOrder + index,
            })),
          },
        },
        include: withItems,
      });
    }),

  setItemChecked: protectedProcedure
    .meta({ openapi: { method: "PUT", path: "/shopping-lists/items/{itemId}/checked" } })
    .input(z.object({ itemId: objectId, checked: z.boolean() }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { count } = await ctx.prisma.shoppingListItem.updateMany({
        where: { id: input.itemId, list: { userId: ctx.user.id } },
        data: { checked: input.checked },
      });
      if (count === 0) throw itemNotFound();
      return { success: true };
    }),

  deleteItem: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/shopping-lists/items/{itemId}" } })
    .input(z.object({ itemId: objectId }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { count } = await ctx.prisma.shoppingListItem.deleteMany({
        where: { id: input.itemId, list: { userId: ctx.user.id } },
      });
      if (count === 0) throw itemNotFound();
      return { success: true };
    }),

  delete: protectedProcedure
    .meta({ openapi: { method: "DELETE", path: "/shopping-lists/{listId}" } })
    .input(z.object({ listId: objectId }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { count } = await ctx.prisma.shoppingList.deleteMany({
        where: { id: input.listId, userId: ctx.user.id },
      });
      if (count === 0) throw listNotFound();
      return { success: true };
    }),
});
