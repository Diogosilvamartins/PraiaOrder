import { NextResponse, type NextRequest } from 'next/server'
import { readImage } from '@/features/image'

/** Logo, capa e foto de produto. O id muda a cada troca, então a imagem de um endereço nunca muda. */
export async function GET(_: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const data = await readImage((await params).id)
  if (!data) return new NextResponse(null, { status: 404 })
  return new NextResponse(new Uint8Array(data), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable' } })
}
