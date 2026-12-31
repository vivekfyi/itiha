import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    'bin/itiha': 'src/index.ts',
  },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  splitting: false,
  clean: false, // keep dist/ui and dist/mcp-app.html built by @itiha/ui
  sourcemap: true,
  dts: false,
  noExternal: ['@itiha/core'],
  external: [
    'better-sqlite3',
    '@modelcontextprotocol/server',
    '@modelcontextprotocol/node',
    'chokidar',
    'commander',
    'gray-matter',
    'ulid',
    'zod',
  ],
  banner: {
    js: '#!/usr/bin/env node',
  },
});
