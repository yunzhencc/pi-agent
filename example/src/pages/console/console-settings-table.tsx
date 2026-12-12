import type { JSX, ReactNode } from 'react'

const cellClass = 'px-2 py-1 sm:px-4'

export function ConsoleSettingsTable({ label, columns, saving, children }: {
  label: string
  columns: readonly [string, string, string]
  saving: boolean
  children: ReactNode
}): JSX.Element {
  return (
    <div className="overflow-x-auto rounded-lg border border-white/9 bg-[#202020]">
      <table aria-label={label} aria-busy={saving} className="w-full table-fixed border-collapse text-start">
        <colgroup>
          <col className="w-[26%] sm:w-[20%]" />
          <col className="w-[30%] sm:w-[39%]" />
          <col />
        </colgroup>
        <thead className="bg-[#2b2b2b] text-xs text-[#a0a0a4]">
          <tr className="h-8">
            {columns.map(column => <th key={column} scope="col" className={`${cellClass} text-start font-normal`}>{column}</th>)}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

export function ConsoleSettingsRow({ label, description, children }: {
  label: string
  description: string
  children: ReactNode
}): JSX.Element {
  return (
    <tr className="border-t border-white/7 even:bg-[#292929] hover:bg-[#363636] focus-within:bg-[#363636]">
      <th scope="row" className={`${cellClass} text-start text-sm font-medium`}>{label}</th>
      <td className={`${cellClass} text-xs text-[#aaaab0] sm:text-sm`}>{description}</td>
      <td className={cellClass}>{children}</td>
    </tr>
  )
}
