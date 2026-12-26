import { expect, it } from 'vitest'
import { EMOJI, isEmoji } from '@/features/menu/emoji'

it('só aceita os emojis da lista, ou nenhum', () => {
  expect(EMOJI.every(isEmoji)).toBe(true)
  expect(isEmoji('<b>')).toBe(false)
  expect(new Set(EMOJI).size).toBe(EMOJI.length)
})
