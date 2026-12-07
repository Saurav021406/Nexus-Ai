import type { SVGProps } from 'react'

const paths = {
  home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
  import: 'M12 16V3m-4 4 4-4 4 4M3 14v6a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-6',
  chat: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm3 5h8m-8 4h5',
  chart: 'M3 3v18h18M8 16v-4m5 4V7m5 9v-6',
  database: 'M20 5c0 1.66-3.58 3-8 3S4 6.66 4 5s3.58-3 8-3 8 1.34 8 3ZM4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3',
  report: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6',
  sheet: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6m-3-4v4',
  operations: 'M4 17h16M4 7h16M9 4v6m6 4v6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  alerts: 'M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Zm-8 12a2 2 0 0 0 4 0',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  logout: 'M10 4H5v16h5m4-12 4 4-4 4m-5-4h12',
} as const

export type WorkspaceIconName = keyof typeof paths

export default function WorkspaceIcon({ name, ...props }: SVGProps<SVGSVGElement> & { name: WorkspaceIconName }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
    <path d={paths[name]} />
  </svg>
}
