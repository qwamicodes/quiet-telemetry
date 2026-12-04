import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { SkulletProvider } from 'skullet/react'
import { Toaster } from '@/components/ui/toaster'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeProvider } from '@/lib/theme'

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 1_000 } },
  })
}

/**
 * soft · skeletons (P4.3): pill bars on a slow pulse. Colours are not set here:
 * `--skullet-base` / `--skullet-highlight` live in styles.css beside the soft
 * tokens, so they follow the `.dark` / `.light` class rather than the OS.
 */
const SKELETONS = { radius: '999px', animation: 'pulse', speed: 'slow' } as const

export function Providers({ client, children }: { client: QueryClient; children: ReactNode }) {
  return (
    <ThemeProvider>
      <SkulletProvider theme={SKELETONS}>
        <QueryClientProvider client={client}>
          <TooltipProvider delay={300}>
            {children}
            <Toaster position="bottom-right" />
          </TooltipProvider>
        </QueryClientProvider>
      </SkulletProvider>
    </ThemeProvider>
  )
}
