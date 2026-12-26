const ANSWERS = [['yes', 'Precisa de preparo', 'Drink, suco, caipirinha'], ['no', 'Já vem pronta', 'Lata, garrafa']] as const

/** Duas respostas grandes, um toque. "Já vem pronta" pula o Preparando e vai direto para o garçom. */
export function NeedsPrep({ value, onChange }: { value: string; onChange: (value: 'yes' | 'no') => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="font-semibold">Essa bebida precisa de preparo?</legend>
      <div className="grid grid-cols-2 gap-2">
        {ANSWERS.map(([answer, label, hint]) => (
          <label key={answer} className={`flex min-h-16 cursor-pointer flex-col justify-center rounded-control border px-3 py-2 text-base has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-deep ${value === answer ? 'border-brand bg-brand-soft' : 'border-field bg-white'}`}>
            <input type="radio" name="needsPrep" value={answer} required className="sr-only" checked={value === answer} onChange={() => onChange(answer)} />
            <strong>{label}</strong>
            <span className="text-muted">{hint}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
