import { NextResponse, type NextRequest } from 'next/server'
import { queueView } from '@/features/queue/queue'

export async function GET(_: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const view = await queueView((await params).code)
  return NextResponse.json({ entry: view?.entry ?? null }, { headers: { 'Cache-Control': 'no-store' } })
}
