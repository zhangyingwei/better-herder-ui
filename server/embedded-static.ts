/**
 * Build-time replacement: `scripts/build-server.mjs` resolves this module to a
 * virtual module that carries the gzipped `dist/` files. During development the
 * real file exports `undefined`, so the server keeps serving `dist/` from disk.
 */
export interface EmbeddedStatic {
  buildId: string;
  files: Record<string, string>;
}

export const embeddedStatic: EmbeddedStatic | undefined = undefined;
