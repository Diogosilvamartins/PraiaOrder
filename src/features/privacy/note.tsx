/** Aviso nas telas em que o cliente informa dados. Abre em outra aba para não perder o que já foi preenchido. */
export function PrivacyNote() {
  return (
    <p className="text-base text-muted">
      O estabelecimento usa seus dados só para falar com você e entregar o pedido, e eles são apagados depois de 90 dias.{' '}
      <a href="/privacidade" target="_blank" rel="noopener" className="font-semibold underline">Aviso de privacidade</a>
    </p>
  )
}
