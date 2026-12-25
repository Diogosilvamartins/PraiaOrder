import { Skeleton } from './ui'

export function Loading() {
  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 md:p-6 lg:p-10">
      <div className="h-11 w-56 animate-pulse rounded-control bg-line" />
      <Skeleton />
    </main>
  )
}
