import Link from 'next/link'

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md p-4 pt-16">
      <div className="card space-y-3 text-center">
        <h1 className="font-display text-3xl font-bold">Página não encontrada</h1>
        <p className="text-muted">O endereço não existe ou você não tem acesso a ele.</p>
        <Link href="/" className="inline-flex min-h-12 items-center rounded-control bg-brand px-6 font-bold text-white">Voltar ao início</Link>
      </div>
    </main>
  )
}
