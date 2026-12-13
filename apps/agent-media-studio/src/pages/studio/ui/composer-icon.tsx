import type { JSX } from 'react'

const modePaths = {
  agent: 'M5 5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-1-2V7a2 2 0 0 1 2-2Zm3 6h.01m4 0h.01m4 0h.01',
  video: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm5 4 6 4-6 4Z',
  image: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm-2 12 5-5 4 4 3-3 6 6M16 8h.01',
  text: 'M5 4h14v16H5zM8 9h8m-4 0v7',
  reference: 'M12 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7m-3-8v6m-3-3h6',
  frames: 'M9 7h11v13H9zM15 4H4v13',
  edit: 'M4 5h16v14H4zM7 15l1-4 6-5 2 2-6 6-3 1z',
  model: 'M5 8v8m5-11v14m5-10v6m4-9v12',
  check: 'm5 12 4 4L19 6',
  plus: 'M12 4v16M4 12h16',
  copy: 'M8 16H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v3M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z',
  chevron: 'm7 10 5 5 5-5',
  send: 'M12 19V5m-6 6 6-6 6 6',
}

export function ComposerIcon({ name, size = 16 }: { name: keyof typeof modePaths, size?: number }): JSX.Element {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      <path d={modePaths[name]} />
    </svg>
  )
}
