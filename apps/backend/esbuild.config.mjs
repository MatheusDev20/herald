import { build } from 'esbuild';

// Bundles the output of tsc, not src/: esbuild drops the decorator metadata Nest reads.
await build({
  entryPoints: ['dist/lambda.js'],
  outfile: 'dist-lambda/index.mjs',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  // Keeps class names, which Nest prints in its logs.
  keepNames: true,
  // CommonJS dependencies (express, pg) still call require().
  banner: {
    js: "import { createRequire as bannerRequire } from 'node:module'; const require = bannerRequire(import.meta.url);",
  },
  // Optional packages Nest and pg only load if they are installed.
  external: ['@nestjs/microservices', '@nestjs/websockets', 'class-transformer', 'class-validator', 'pg-native'],
  logLevel: 'info',
});
