import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('toda dependência tem versão exata', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const loose = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).filter(([, v]) => !/^\d+\.\d+\.\d+$/.test(v as string))
  expect(loose).toEqual([])
})
