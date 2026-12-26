import type { MetadataRoute } from 'next'
import { PALETTES } from '@/features/palette'

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Praia Order', short_name: 'Praia Order', lang: 'pt-BR', start_url: '/', display: 'standalone',
    background_color: '#ffffff', theme_color: PALETTES.cinza.swatch,
    icons: [192, 512].flatMap((size) => (['any', 'maskable'] as const).map((purpose) => (
      { src: `/icons/${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose }))),
  }
}
