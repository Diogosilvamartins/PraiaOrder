const SIZES = { logo: [512, 512], banner: [1200, 400], product: [800, 600] } as const
export type ImageKind = keyof typeof SIZES

/** Reduz no aparelho: economiza a internet, cabe no banco e tira a localização que o celular grava na foto. */
export async function shrink(file: File, kind: ImageKind): Promise<Blob> {
  const [width, height] = SIZES[kind]
  const image = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  // A logo aparece inteira; a capa e o prato preenchem o espaço e cortam a sobra.
  const scale = (kind === 'logo' ? Math.min : Math.max)(width / image.width, height / image.height)
  const [w, h] = [image.width * scale, image.height * scale]
  context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h)
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('jpeg'))), 'image/jpeg', 0.85))
}
