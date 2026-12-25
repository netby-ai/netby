import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { nitro } from 'nitro/vite'
import viteReact from '@vitejs/plugin-react'

export default defineConfig({
  resolve: { tsconfigPaths: true },
  /* Better Auth and its plugins go into one server bundle. Left to
     themselves, better-auth landed in the app's bundle and its plugins in
     nitro's, each with its own copy of better-auth's request state, so
     what the OAuth provider attached to a Google sign-in (the agent's
     request) never reached the state that sign-in saved, and after Google
     the person went to their groups instead of back to the agent. */
  ssr: { noExternal: ['better-auth', /^@better-auth\//] },
  plugins: [tanstackStart(), nitro(), viteReact()],
})
