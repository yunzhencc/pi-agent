import type { ComponentProps, JSX } from 'react'
import { Button } from '@mantine/core'
import { cn } from 'cn'

export function ComposerModeButton({ className, ...props }: ComponentProps<typeof Button<'button'>>): JSX.Element {
  return (
    <Button
      type="button"
      variant="default"
      size="compact-md"
      {...props}
      className={cn('h-(--control-size)! rounded-[10px]! border-0! bg-transparent! text-[13px]! font-normal! text-[#eeede8]! [&:is(:hover,[data-expanded])]:bg-white/9! [&_[data-position=left]]:me-1! [&_[data-position=right]]:ms-1!', className)}
    />
  )
}

export function ParameterChevron({ className }: { className?: string }): JSX.Element {
  return <span className={cn('size-[5px] -translate-y-px rotate-45 [border-right:1px_solid_currentColor] [border-bottom:1px_solid_currentColor]', className)} aria-hidden="true" />
}
