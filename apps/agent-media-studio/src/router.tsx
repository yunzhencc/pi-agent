import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

// eslint-disable-next-line ts/explicit-function-return-type
export function getRouter() {
  return createRouter({ routeTree })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
