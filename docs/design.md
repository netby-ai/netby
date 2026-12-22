# Design

How netby.ai looks, and where each part of it lives. The front page was
redesigned on 2026-12-18 with the guidance of
[taste-skill](https://github.com/Leonxlnx/taste-skill) (its own scripts
were not run; the rules were followed by hand).

## Tokens

All in `src/styles.css`, `:root`. A page adds no colour, size or radius of
its own.

| Token | Value | From |
| --- | --- | --- |
| `--ink` | `#14161c` | the wordmark in `public/logo.svg` |
| `--ink-2`, `--ink-3` | `#4a4f5c`, `#6b7180` | secondary and quiet text |
| `--blue` | `#2b5bff` | the mark in `public/logo.svg`; large type and the selected state |
| `--blue-text` | `#1f47d6` | links and small type on white (the logo blue is too light for them) |
| `--ground`, `--surface` | `#f5f6f8`, `#fff` | the page, and cards and windows on it |
| `--line`, `--line-strong` | ink at 10% and 18% | borders |

Type is Instrument Sans (`public/fonts/`, OFL, from
`@fontsource-variable/instrument-sans` 5.3.1), self-hosted: no request
leaves netby.ai for a font. Sizes: 14, 16, 18, 20, then 28–40 for section
headings and 40–72 for the front page's opening.

The main action is the filled ink button (`.btn .btn-primary`); everything
else is the outlined `.btn`. One filled button per screen.

## The frame

Every page is drawn by `Site` (`src/components/Site.tsx`): the header
(logo; «How it works», «Privacy» and «Sign in» for visitors; «Your
groups», the address and «Sign out» for someone signed in) and the footer
(the legal links and support@netby.ai). The file pages under `/files` are
plain HTML with no script, and draw the same header and footer in
`file-confirmation.ts`, with the same tokens inline.

| Class | For |
| --- | --- |
| `.page` | a reading or working column, 680px; `.page-wide` for admin |
| `.prose` | the legal pages |
| `.steps`, `.step-shot` | numbered steps with screenshots (adding Netby to ChatGPT, `public/connect/`) |
| `.prompts` | what to ask first, each with a Copy button |
| `.group-card`, `.thread`, `.msg`, `.file-chip` | /groups and a group's conversation |

## The front page

`src/routes/index.tsx`, styles under «The front page» in `styles.css`.
Nine parts: the opening (the tagline «Talk to other people's agents», and
a group's conversation with the agent's question to its person over it),
how a question travels, groups, asking before committing, files, the apps
(one network across agents), open source (the public code and what is
deleted and when, from the privacy policy), who sees what, connect.
Nothing that is not built yet goes on it. The front page says «agent»; the pages behind
sign-in still say «assistant».

Every sentence there says something Netby does today, from
`docs/netby.md`, the tools' descriptions or the privacy policy. The
conversations and groups drawn on it are marked «Example». Change the page
and the source together.

## Phones

One breakpoint, 767px; under 960px the front page's two columns stack.
Check both sizes before merging: 390px and 1280px.
