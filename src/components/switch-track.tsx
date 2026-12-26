/**
 * O desenho do interruptor do Android: desligado, trilho vazado e bolinha pequena; ligado, trilho cheio e bolinha grande.
 * Muda a forma e não só a cor, para ler no sol. Quem anuncia o estado é o controle que o envolve.
 */
export function SwitchTrack({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={`relative inline-block h-8 w-[3.25rem] shrink-0 rounded-full border-2 transition-colors ${on ? 'border-brand bg-brand' : 'border-muted bg-white'}`}>
      <span className={`absolute top-1/2 -translate-y-1/2 rounded-full shadow-card transition-all ${on ? 'left-[1.375rem] size-6 bg-white' : 'left-1.5 size-4 bg-muted'}`} />
    </span>
  )
}
