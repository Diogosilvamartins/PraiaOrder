/** Envia uma ação do PDV. Lança se não houver resposta: aí não dá para saber se chegou. */
export async function send<T>(establishmentId: string, body: unknown): Promise<T> {
  const response = await fetch(`/e/${establishmentId}/pdv/acao`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 401) window.location.reload()
  if (!response.ok) throw new Error(`http ${response.status}`)
  return response.json() as Promise<T>
}
