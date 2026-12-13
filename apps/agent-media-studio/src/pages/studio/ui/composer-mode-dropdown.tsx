import type { JSX, ReactNode } from 'react'
import { Menu } from '@mantine/core'

export function ComposerModeDropdown({ label, children }: { label: string, children: ReactNode }): JSX.Element {
  return (
    <Menu.Dropdown
      className="border-[#38393b]! bg-[#242526]! p-[5px]! [&_[role=menuitemradio]]:min-h-[34px] [&_[role=menuitemradio]]:rounded-[7px]! [&_[role=menuitemradio]]:px-2! [&_[role=menuitemradio]]:text-[#eeede8]!"
      aria-label={label}
    >
      <Menu.Label>{label}</Menu.Label>
      {children}
    </Menu.Dropdown>
  )
}
