export const PALETTES = {
  cinza: { label: 'Cinza', swatch: '#3d444b', dot: 'bg-[#3d444b]' },
  verde: { label: 'Verde', swatch: '#2f5d46', dot: 'bg-[#2f5d46]' },
  ambar: { label: 'Âmbar', swatch: '#754614', dot: 'bg-[#754614]' },
} as const
export type PaletteName = keyof typeof PALETTES

/** A escolha é do aparelho, num cookie, para o servidor já desenhar na cor certa. */
export const PALETTE_COOKIE = 'praia_paleta'
export const paletteOf = (value: string | undefined): PaletteName =>
  value !== undefined && Object.hasOwn(PALETTES, value) ? (value as PaletteName) : 'cinza'
