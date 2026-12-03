import type { ReactNode } from 'react'

/** Outline icons on a 24px grid: rounded shapes, one stroke width, drawn with currentColor. */
const icons: Record<string, ReactNode> = {
  // dashboard tiles
  Overview: <>
    <rect x="3" y="3" width="7.5" height="9" rx="2" />
    <rect x="13.5" y="3" width="7.5" height="5" rx="2" />
    <rect x="13.5" y="11" width="7.5" height="10" rx="2" />
    <rect x="3" y="15" width="7.5" height="6" rx="2" />
  </>,
  // house with a rounded door
  Home: <>
    <path d="M3.5 10.5 12 3.5l8.5 7" />
    <path d="M5.5 9v10a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9" />
    <path d="M10 21v-5a2 2 0 0 1 4 0v5" />
  </>,
  // stacked layers
  Workloads: <>
    <path d="M12 3 3 7.5l9 4.5 9-4.5z" />
    <path d="m3 12 9 4.5 9-4.5" />
    <path d="m3 16.5 9 4.5 9-4.5" />
  </>,
  // three connected nodes
  Networking: <>
    <rect x="9" y="2.5" width="6" height="5" rx="1.5" />
    <rect x="2.5" y="16.5" width="6" height="5" rx="1.5" />
    <rect x="15.5" y="16.5" width="6" height="5" rx="1.5" />
    <path d="M12 7.5V12M5.5 16.5V14a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v2.5" />
  </>,
  // database cylinder
  Storage: <>
    <ellipse cx="12" cy="5.5" rx="8" ry="3" />
    <path d="M4 5.5v13c0 1.66 3.58 3 8 3s8-1.34 8-3v-13" />
    <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
  </>,
  // sliders with knobs
  Configuration: <>
    <path d="M4 6h8.5M17.5 6H20M4 12h2.5M11.5 12H20M4 18h10.5" />
    <circle cx="15" cy="6" r="2.5" />
    <circle cx="9" cy="12" r="2.5" />
    <circle cx="17" cy="18" r="2.5" />
  </>,
  // server rack
  Compute: <>
    <rect x="3" y="3.5" width="18" height="7" rx="2" />
    <rect x="3" y="13.5" width="18" height="7" rx="2" />
    <path d="M7 7h.01M7 17h.01M11 7h6M11 17h6" />
  </>,
  // two people
  'User Management': <>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2.5 20.5a6.5 6.5 0 0 1 13 0" />
    <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.2a6.5 6.5 0 0 1 3.5 6.3" />
  </>,
  // shield with a check mark
  Administration: <>
    <path d="M12 2.8 19.5 5.6v5.9c0 4.6-3.2 8.1-7.5 9.7-4.3-1.6-7.5-5.1-7.5-9.7V5.6z" />
    <path d="m9 12 2.2 2.2L15.5 10" />
  </>,
}

export default function NavIcon({ name }: { name: string }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {icons[name]}
    </svg>
  )
}
