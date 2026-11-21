# `src/shared/`
Last edited: 2026-11-20

Contracts shared between `src/client/` and `src/server/`. Types, schemas, and
API path constants live here. No runtime side effects, no React or Fastify
imports.

Every request body and query string has one zod schema here, and its type is
derived from it (`z.input`/`z.output`), so client and server can't drift. The
server validates with these schemas; the client builds requests from the same
module (`encodePhotosQuery`, `mediaResourcePath`). `contracts.test.ts` checks
that what the client encodes, the schema parses back. Response types stay
plain interfaces: only the server builds them. On-disk file formats are
server-only and live under `src/server/`.

## Changelog

### 2026-11-20
- Request and query schemas moved here from the server; their types are derived from them.

### 2026-07-30
- Aligned this shared-contract reference with the repository documentation schema.
