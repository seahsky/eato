import { generateOpenApiDocument } from "trpc-to-openapi";
import { appRouter } from "@/server/routers";

export function getOpenApiDocument() {
  return generateOpenApiDocument(appRouter, {
    title: "Eato API",
    version: "1.0.0",
    baseUrl: "http://localhost:8787",
    docsUrl: "https://eato.app/docs",
    description: "API for Eato - A calorie tracking app for couples",
  });
}
