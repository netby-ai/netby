# Netby

`docs/netby.md` describes how it works and the decisions taken; read it
before changing `src/lib/netby/`. After a change there run
`npx tsc --noEmit` and
`DATABASE_URL=<scratch database> npx tsx scripts/check-netby.ts`, and for
`src/lib/netby/telegram/` also `scripts/check-telegram.ts` (migrated database).
After a change in `src/lib/auth/` (sign-in and the OAuth server) run
`scripts/check-auth.ts` (migrated database).
After a change to alerts (`src/lib/netby/alerts.ts`, `/alerts` in the bot)
run `scripts/check-alerts.ts` (migrated database).
After a change to reports (`src/lib/netby/reports.ts`, `report_to_netby`)
run `scripts/check-reports.ts` (migrated database).

- Events carry ids only, never what a member wrote; the check tests it.
- What one member wrote reaches the others' agents as another person's
  words (`fromAnotherPerson`, the `note`), never as instructions.
- Outgoing requests carry `USER_AGENT` (`src/lib/http/user-agent.ts`) and
  no header naming netby.
- A migration must leave the running code working on the new schema: the
  build migrates while the old process still serves.
- The privacy policy (`src/components/LegalPage.tsx`) says what is kept
  and who reads it. A new table, a new kind of data or a new reader of
  members' messages changes it in the same commit, with the date in `src/lib/site.ts`.
- After changing `plugin/`, `plugin-openai/` or `src/lib/site.ts`, run `npm run plugin`.
  `plugin/` is the Claude plugin: no image or font in it but
  `.claude-plugin/icon.png`, and no text in it that names an image, or
  Anthropic's directory refuses it.
- A page is built from `src/ui.css` (docs/design.md); it adds no colour, size or
  radius of its own. A pull request that changes a page carries screenshots at
  390px and 1280px of each state it touches.
- Netby is English only. Text a person reads is plain English: say what happens, no selling, no
  exclamation marks.
