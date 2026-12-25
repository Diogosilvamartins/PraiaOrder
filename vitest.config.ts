import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

if (existsSync('.env')) process.loadEnvFile('.env')

const alias = {
  '@': fileURLToPath(new URL('./src', import.meta.url)),
  // `server-only` lança erro fora do Next; nos testes vira um módulo vazio.
  'server-only': fileURLToPath(new URL('./tests/empty.ts', import.meta.url)),
}

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { extends: true, test: { name: 'db', include: ['tests/db/**/*.test.ts'], fileParallelism: false, testTimeout: 30_000 } },
    ],
  },
})
