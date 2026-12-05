import { RouterProvider } from '@tanstack/react-router'
import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { finishBoot } from '@/lib/boot'
import { makeQueryClient, Providers } from '@/providers'
import { makeRouter } from '@/router'
import './styles.css'

const client = makeQueryClient()
const router = makeRouter(undefined, client)

/** Ends the boot splash once the app has painted. */
function BootDone() {
  useEffect(finishBoot, [])
  return null
}

// biome-ignore lint/style/noNonNullAssertion: index.html always has #root
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Providers client={client}>
      <RouterProvider router={router} />
      <BootDone />
    </Providers>
  </StrictMode>,
)
