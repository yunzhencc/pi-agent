import type { JSX, ReactNode } from 'react'
import { ColorSchemeScript, createTheme, mantineHtmlProps, MantineProvider, Tooltip } from '@mantine/core'
import mantineStyles from '@mantine/core/styles.css?url'
import { Notifications } from '@mantine/notifications'
import notificationStyles from '@mantine/notifications/styles.css?url'
import { createRootRoute, HeadContent, Scripts } from '@tanstack/react-router'
import styles from '@/styles.css?url'

const theme = createTheme({
  components: {
    Tooltip: Tooltip.extend({
      classNames: {
        tooltip: 'text-xs/[18px]! text-white! [&:not(.inline-reference-preview)]:rounded-lg! [&:not(.inline-reference-preview)]:bg-black! [&:not(.inline-reference-preview)]:px-2! [&:not(.inline-reference-preview)]:py-1!',
      },
      defaultProps: {
        position: 'top',
        withArrow: false,
        events: { hover: true, focus: true, touch: false },
      },
    }),
  },
})

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Pi Agent' },
    ],
    links: [
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      { rel: 'stylesheet', href: mantineStyles },
      { rel: 'stylesheet', href: notificationStyles },
      { rel: 'stylesheet', href: styles },
    ],
  }),
  shellComponent: Document,
})

function Document({ children }: { children: ReactNode }): JSX.Element {
  return (
    <html lang="zh-CN" {...mantineHtmlProps}>
      <head>
        <ColorSchemeScript forceColorScheme="dark" />
        <HeadContent />
      </head>
      <body>
        <MantineProvider theme={theme} forceColorScheme="dark">
          <Notifications position="top-center" />
          {children}
        </MantineProvider>
        <Scripts />
      </body>
    </html>
  )
}
