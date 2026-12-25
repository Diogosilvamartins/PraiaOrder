'use client'
import { Button, Empty } from './ui'

/** Falhou só esta parte: o menu continua e dá para tentar de novo. */
export function RouteError({ reset }: { reset: () => void }) {
  return (
    <main className="p-4 md:p-10">
      <Empty title="Não deu para carregar">
        <p role="alert">Confira a internet e tente de novo.</p>
        <Button type="button" onClick={reset}>Tentar de novo</Button>
      </Empty>
    </main>
  )
}
