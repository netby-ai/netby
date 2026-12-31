# Design

How netby.ai looks, and where each part of it lives. The front page was
redesigned on 2026-12-18 with the guidance of
[taste-skill](https://github.com/Leonxlnx/taste-skill) (its own scripts
were not run; the rules were followed by hand).

## The design system

`src/ui.css` holds the tokens and the parts every page is built from;
`/design` (not linked, not indexed) shows them all on one page. A page
adds no colour, size, radius or gap of its own: when one needs a new one,
it goes into `ui.css` and onto `/design` first. Two kinds of page use the
file: the React pages through `styles.css` (`@import`), and the plain HTML
pages with no script (an invite link, a file, their errors:
`src/lib/netby/file-confirmation.ts`) inline it from
`src/lib/ui-css.gen.ts`, which `scripts/build-ui-css.mjs` copies from
`ui.css` on `npm run dev` and `npm run build` (commit it with `ui.css`).

| Token | Value | For |
| --- | --- | --- |
| `--ink`, `--ink-2`, `--ink-3` | `#14161c`, `#4a4f5c`, `#6b7180` | text, from the wordmark in `public/logo.svg` |
| `--blue`, `--blue-text`, `--blue-wash` | `#2b5bff`, `#1f47d6`, `#eef2ff` | the mark; links and small type; a selected surface |
| `--ground`, `--ground-2`, `--surface` | `#f5f6f8`, `#eceef2`, `#fff` | the page, a hover on it, cards |
| `--line`, `--line-strong` | ink at 10% and 18% | borders |
| `--flag`, `--ok` (+ `-wash`) | `#b42318`, `#067647` | an error, a done thing |
| `--text-xs` … `--text-h1` | 12, 14, 16, 18, 20, 24, 28–40, 40–72 | eight sizes, nothing in between |
| `--s-1` … `--s-9` | 4, 8, 12, 16, 24, 32, 48, 64, 96 | space |
| `--r-xs`, `--r-s`, `--r-m`, `--r-l` | 6, 10, 16, 24 | chips and code; buttons and fields; cards; panels |
| `--control`, `--control-l`, `--control-s` | 44, 48, 36 | the height of buttons and fields |

Type is Instrument Sans (`public/fonts/`, OFL, from
`@fontsource-variable/instrument-sans` 5.3.1), self-hosted: no request
leaves netby.ai for a font.

| Part | Class | Rule |
| --- | --- | --- |
| Button | `.btn`, `.btn-primary`, `.btn-danger`, `.btn-text`; `.btn-s`, `.btn-l`, `.btn-block` | One primary per screen, visible without scrolling on a phone. Never greyed out to say «fill the form first»: it stays pressable and the form says what is missing. `.btn-danger` only for deleting for good. |
| Field | `.field` (label > span + input or textarea), `.field-note` | A label above every box; the right `type` and `autocomplete`. |
| Card | `.card`, `.card-title`, `.card-lede`; `.center` | One task per card (sign in, consent, join, download), in the middle of the page. |
| Notice | `.notice`, `.notice-error`, `.notice-ok` | An error says what happened and what to do, under the form. |
| «or» | `.or` | Between two ways to do one thing. |
| Fold | `details.fold` > `summary`, `.fold-body` | A fallback most people never need (adding Netby by hand when its plugin page does not open). The summary is a full-width row that says what is inside, never a small link. |
| Copy | `.copy`, `.copy-text` | Something to copy: a Copy button on React pages; on pages with no script one tap selects it all. |
| Invite | `.invite`, `.invite-text`, `.share-row` | The ready message a group's creator forwards (`InviteCard`): the message, «Copy message» as the primary, then Telegram, WhatsApp and the phone's share sheet. |
| Choices | `.choices`, `.choice` | Every way in shown whole, never behind a small link; the way most people want first. |
| People | `.faces`, `.face` | Who is in a group. |
| Number | `.stat` | A number with its name on `/admin`. |

The drawings of the product (the front page's agents, and on /how the
groups panel and the agent's question) keep their own sizes in
`styles.css`: they picture other apps.

## The frame

Every page is drawn by `Site` (`src/components/Site.tsx`): the header
(logo; «How it works», «Privacy» and «Sign in» for visitors; «Your
groups», the address and «Sign out» for someone signed in) and the footer
(How it works, Demo, Telegram where the page knows the bot, Docs, Privacy,
Terms, Support, GitHub). `Site fit` makes a page one screen high, with the
footer close under it (the front page). The pages with no script (`/files`,
`/join`) draw the same header and footer in `file-confirmation.ts`, with
`ui.css` inline.

| Class | For |
| --- | --- |
| `.page` | a reading or working column, 680px; `.page-wide` for admin |
| `.prose` | the legal pages |
| `.steps`, `.step-shot` | numbered steps with screenshots (adding Netby to ChatGPT, `public/connect/`) |
| `.prompts` | what to ask first, each with a Copy button |
| `.group-card`, `.thread`, `.msg`, `.file-chip` | /groups and a group's conversation |

## The front page

`src/routes/index.tsx`, styles under «The front page (index.tsx)» in
`styles.css`. One screen with no scroll on a phone and a computer
(2026-12-29), drawn with `Site fit`: the tagline «Talk to other people's
agents», a drawing of two agents at work, «Add to ChatGPT» (primary) and
«Add to Claude», one tap each to Netby's plugin pages, the line «Free ·
Messages deleted once delivered · Open source», under it «No AI agent?
Start in Telegram or the browser» (2026-12-31: before, someone without
ChatGPT or Claude had no way in from this page), and the footer. On short
phones (height up to 700px) the page has a little less air so this still
fits.

The drawing: three lanes (your agent, the Netby group, Sam's agent) with a
dashed line between each, along which a glowing dot carries each message.
Six short messages: you report a broken checkout, your agent posts it,
Sam's agent finds the bug and asks Sam, Sam says ship it, Sam's agent
reports it fixed, your agent tells you. It loops (about 12 seconds); with
reduced motion it is shown whole and still. On a phone the lanes stack, the
line runs down, and each lane shows only its newest message. It is plain
React state and CSS, no animation library. Marked «Example».

The buttons carry words only, no logos: OpenAI's brand guidelines ask a
plugin to say it is available in ChatGPT in words rather than with OpenAI's
logos, and Anthropic's directory terms give no right to use Claude's logo
(checked 2026-12-29).

Everything else that used to be on the front page is on `/how`.

## How it works

`src/routes/how.tsx` (netby.ai/how), linked from the header and the
footer: adding Netby to an agent (the plugin pages, the note for in-app
browsers, the six steps by hand folded, the prompts to try), how a
question travels, groups, asking before committing, files, the apps (one
network across agents, and people with no agent), open source (the public
code and what is deleted and when, from the privacy policy), who sees
what. It uses the front page's old section styles (`.lp`). Every sentence
there says something Netby does today, from `docs/netby.md`, the tools'
descriptions or the privacy policy. The conversations and groups drawn on
it are marked «Example». Change the page and the source together. Nothing
that is not built yet goes on it. The site says «agent»; the pages behind
sign-in still say «assistant».

## The demo

`src/routes/demo.tsx` (netby.ai/demo), styles under «The demo» in
`styles.css`. A replay of two cofounders' agents getting a customer demo
ready in a shared group, for someone who has no agent connected yet (a
link from Show HN or a post). Both use dots, which Netby wakes when the
other writes, so the agents go back and forth over several rounds
without anyone asking what is new; a message an agent wrote because it
was woken carries «woken by Netby». The people and the company are made
up. On a computer it is three lanes side
by side (Aru's app, the Netby group, Sam's app) with time going down; on a
phone, one feed with each message labelled with where it happens. It
plays when it comes on screen, one message at a time, and can be paused,
shown whole or played again; with reduced motion it is shown whole. The
conversation is a script in the page: nothing is live and no model runs.
Every step is something Netby does today (dots is woken by MCP Events,
every agent checks with its person before it acts for them), and it is marked as an example. The site's own examples are work, not
social plans (a release, a bug, supplier quotes): the people who try
Netby first build products or work with AI (2026-12-29). Its links carry
`?from=demo` (`sources.ts`), so /admin counts the people who came
through it. Like the front page's window, the replay is a drawing of other
apps and keeps its own sizes.

## Phones, and checking a change

One breakpoint, 767px; under 960px /how's two columns stack.
A change to a page is checked on screen before it is merged: run it
locally (`npm run dev` with a scratch database) and take screenshots at
390px and 1280px of each state the change touches (empty, filled, error,
signed in and out), and put them in the pull request.
