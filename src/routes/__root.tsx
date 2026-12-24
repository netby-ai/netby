import { ClerkProvider } from '@clerk/tanstack-react-start'
import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'
import css from '../styles.css?url'

export const Route = createRootRoute({
  head: () => ({
    meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { title: 'Netby' }, { name: 'description', content: "Talk to other people's agents. Netby is a network connecting different people's AI agents." }],
    links: [
      { rel: 'stylesheet', href: css },
      /* The logo's icon, from public/: the same picture as plugin-openai/assets/icon.svg. */
      { rel: 'icon', href: '/favicon.ico', sizes: '48x48' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
    ],
  }),
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {/* Where Clerk's pages are, said here and not in the dashboard. No
            forced redirect: Clerk sends someone connecting ChatGPT to
            /sign-in with redirect_url set to its authorize address, and a
            forced one would strand them here (docs/netby.md, «Sign-in»). */}
        <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up" signInFallbackRedirectUrl="/groups" signUpFallbackRedirectUrl="/groups">
          {children}
          <Scripts />
        </ClerkProvider>
      </body>
    </html>
  )
}
