const PATHS = {
  home: 'M3 3h8v10H3zM13 3h8v6h-8zM13 11h8v10h-8zM3 15h8v6H3z',
  orders: 'M9 4H6v17h12V4h-3M9 3h6v3H9zM9 11h6M9 15h6',
  tabs: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  menu: 'M4 3v6a3 3 0 0 0 6 0V3M7 3v18M19 3c-3 2-4 5-4 9h4v9',
  spots: 'M12 3a10 9 0 0 1 10 9H2a10 9 0 0 1 10-9zM12 12v9M8 21h8',
  team: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3a4 4 0 0 1 0 8M18 14a7 7 0 0 1 4 7',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6',
  kitchen: 'M6 14h12v6H6zM6 14a4 4 0 1 1 1-8 5 5 0 0 1 10 0 4 4 0 1 1 1 8',
  bar: 'M4 4h16l-8 8zM12 12v8M8 20h8',
  place: 'M3 10l2-6h14l2 6M3 10h18M5 10v11h14V10M9 21v-6h6v6',
  key: 'M15 3a6 6 0 1 1-5 9l-7 7v2h4v-3h3v-3l1-1M16 8h.01',
  logout: 'M10 4H4v16h6M15 8l4 4-4 4M19 12H9',
  open: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  waves: 'M2 7c3-3 4 3 7 0s4 3 7 0 4 2 6 0M2 12c3-3 4 3 7 0s4 3 7 0 4 2 6 0M2 17c3-3 4 3 7 0s4 3 7 0 4 2 6 0',
}
export type IconName = keyof typeof PATHS

export function Icon({ name, className = 'size-6' }: { name: IconName; className?: string }) {
  return (
    <svg aria-hidden="true" className={`shrink-0 ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  )
}
