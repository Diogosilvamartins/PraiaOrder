import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

if (existsSync('.env')) process.loadEnvFile('.env')

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  use: {
    baseURL: 'http://localhost:3000',
    ...devices['Pixel 7'],
    // Para ambientes que já trazem um Chromium instalado.
    launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH || undefined },
  },
  // Testa o build de produção, com cookie `secure` desligado só porque APP_URL local é http.
  webServer: { command: 'pnpm build && pnpm start', url: 'http://localhost:3000/entrar', timeout: 180_000, reuseExistingServer: !process.env.CI },
})
