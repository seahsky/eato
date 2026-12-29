// trpc-to-openapi uses co-body to read bodies in Node servers, never in a Worker. The
// real package crashes a Worker at startup, so wrangler.jsonc puts this in its place.
export default {};
