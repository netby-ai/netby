# Submitting Netby to ChatGPT's plugin directory

The public MCP directories (the official MCP Registry, Glama, Smithery
and others) are in [directories.md](directories.md).

OpenAI lists apps for ChatGPT as plugins, submitted on the OpenAI
platform's dashboard. Once a plugin is approved and published, people
find it in ChatGPT's directory and connect it, including from the phone
app. Until then a person can add `https://netby.ai/mcp` by hand as a
custom MCP server at chatgpt.com in a browser (the front page, `/groups`
and `/support` have the steps with screenshots).

## Build the upload

Run `npm run plugin` with zip and unzip installed. Upload `dist/netby-plugin.zip`.
The build puts `plugin/` (without Claude's manifest and README) and
`plugin-openai/` together and generates portable
`plugin.json` and `mcp.json` at the archive root. Edit the listing once in
`plugin-openai/.codex-plugin/plugin.json` and the endpoint in `plugin/.mcp.json`.
The build checks the publisher and URLs against `src/lib/site.ts`.

The root `plugin.json` and `mcp.json` follow Agent Plugins 1.0.0 and name
their schema in `$schema`: a client turns MCP off for a plugin whose
`mcp.json` has none. `mcp.json` says `streamable-http`, the portable
spec's name for the transport; `.codex-plugin/plugin.json` and `.mcp.json`
stay in the ZIP as the Codex fallback with `"http"`, as Codex and Claude
Code spell it. Both name the one server, `https://netby.ai/mcp`. The
fallback stays because the upload's own error lists `.codex-plugin/plugin.json`
and `.mcp.json` among the files it looks for, and the package with both
was accepted (2026-12-17).

The generated `mcp.json` declares the sign-in at
`mcpServers.netby.extensions["com.openai"].auth`: `{"type": "oauth",
"client": {"mode": "cimd"}, "authorizationUrl": …, "tokenUrl": …}`. The
upload refused the package without `auth.type`, then without the two URLs
(2026-12-18). The URLs are Netby's authorization server's, at the
addresses Clerk had (`https://clerk.netby.ai/oauth/authorize` and
`/oauth/token`, kept on purpose: docs/netby.md, «Sign-in»): `npm run plugin` reads them from
`https://netby.ai/.well-known/oauth-protected-resource/mcp` and the
authorization server's `/.well-known/oauth-authorization-server`, so the
build needs the network and a running netby.ai, and stops if either
document cannot be read or names no https endpoint.
`NETBY_AUTH_METADATA=<file>` builds from a saved copy of the second
document instead. The portal reads the sign-in only from the
uploaded version and has no editor for it, and a draft that has been
connected keeps its first client, so check the MCPs tab after an upload
before connecting. The format was taken from other publishers' packages
(OneUptime's ChatGPT plugin and a public packaging guide), since
developers.openai.com could not be read from where this was written; the
Agent Plugins 1.0.0 schema itself has no field for it.

The listing says nothing about price, payment or offers: OpenAI's review
refused "Free to use." in the long description (2026-12-18, "Remove
pricing, subscription offers, and temporary promotions from the
description."). The build fails on such words in the interface fields,
the release notes and the skill's description.

Edit `scripts/plugin-review.json` for review cases and publication details.
An empty countries array enables all available countries. The walkthrough video for
reviewers is `review.demo_recording_url` (https://youtu.be/Hi_vWj5C6XE, added
2026-12-18); the build refuses a value that is not an https URL.
Keep account details and login instructions in the secure dashboard fields.
See [OpenAI submission guidance](https://developers.openai.com/plugins/deploy/submission).

## What has to be done by hand

1. **Deploy this branch** so the pages and the challenge route are live on
   netby.ai. Check `https://netby.ai/privacy`, `/terms`,
   `/support`.
2. **The support address** is `support@netby.ai` (set up), on the pages
   and in the package (`src/lib/site.ts`, `plugin-openai/.codex-plugin/plugin.json`).
3. **Read the privacy policy and terms.** They name the operator in
   `src/lib/site.ts`, an individual developer, as the one who runs Netby, with no company and
   no country or governing law. A lawyer's look is worth it before the
   directory sends people there. When a company is formed, change
   `operator` in `src/lib/site.ts`, the pages' wording and the manifest.
4. **Verify as an individual** on platform.openai.com. The directory
   shows the verified name as the developer; the manifest's
   `developerName` and `author.name` give the same name, and
   `npm run plugin` checks they match `src/lib/site.ts`. If the verified
   name is spelled differently, change all three.
5. **Upload the package:** `npm run plugin`, then Plugins → Upload new or
   existing plugin → `dist/netby-plugin.zip`. Fill in the listing from
   the manifest (name, descriptions, category, the four addresses).
6. **Verify the domain:** put the token the dashboard gives in Render as
   `OPENAI_APPS_CHALLENGE` (render.yaml declares it), let the service
   restart, check `https://netby.ai/.well-known/openai-apps-challenge`
   shows it, then press verify.
7. **The reviewers' account.** The reviewers sign in with no email or SMS
   codes, magic links or second factor. Netby's sign-in takes a password
   for an account that has one (type the address, press Continue, and the
   page asks for the password), with no second factor and no emailed code
   on a new device:
   - the reviewers' account was carried over from Clerk with its password
     (src/lib/auth/import.ts); nobody new signs up with a password,
     so a new reviewers' account needs a password digest written by hand;
   - try it in a private window on another machine;
   - use a second test account named Sam in the Friday dinner group.
     Follow the setup in each case. Before the inbox case, clear earlier
     unread items and have Sam send “8 pm works” with event processing paused.
     Restore the original group name after the rename case.
8. **Record the walkthrough** showing actual test prompts and results.
   Check playback without signing in and provide the link before review.
9. **Check the imported listing and cases**, connect the MCP server and
   run all five positive and three negative cases. Resolve dashboard
   findings before submitting. Publish separately after approval.

# Submitting Netby to Anthropic's Claude directory

Anthropic lists two things separately, and Netby submits both from the
developer portal at claude.ai/directory/manage, from the same Claude
organization (the one that should own the listings for good: a plugin's
folder belongs to the first organization that submits it):

- **The MCP connector**: the server `https://netby.ai/mcp`, submitted by
  its URL. It gives the listing, the authentication settings and the
  server's health and usage dashboard.
- **The plugin**: `plugin/` in this repository, which is the connector
  (`plugin/.mcp.json`) and the Netby skill
  (`plugin/skills/netby/SKILL.md`). Its Claude manifest is
  `plugin/.claude-plugin/plugin.json`; Anthropic's directory shows
  `plugin/README.md` as its description. `plugin/` holds no image or
  font but `.claude-plugin/icon.png`, which the directory finds by its
  place, and no text names an image: the automated review refused the
  first version (2026-12-24) because the folder had the Codex icons and
  the manifest that names them, which now live in `plugin-openai/`.

Once both are submitted, pair them on the connector's page.

Sources (read 2026-12-23): claude.com/docs/plugins/submit,
claude.com/docs/plugins/pre-submission-checklist,
claude.com/docs/connectors/building/submission,
claude.com/docs/connectors/building/review-criteria,
claude.com/docs/connectors/building/authentication.

## Before submitting

1. **Deploy** this branch so `https://netby.ai/docs/claude`, the
   documentation page both listings point to, is live.
2. **Check the plugin**: `claude plugin validate ./plugin` from the
   repository root should print `Validation passed` with no directory
   warnings. `npm run plugin` checks that the Claude and Codex manifests
   name the same plugin, version and publisher, that the Claude listing
   says nothing about price, and leaves Claude's files out of the ZIP for
   OpenAI. Raise `version` in both manifests with every release.
3. **Test in Claude**: add `https://netby.ai/mcp` as a custom connector
   (the steps are on `/docs/claude`) and call each tool once from a
   conversation. The portal's Test & launch step asks you to confirm this.

## The connector: what to enter in the portal

**Connection.** Universal URL: `https://netby.ai/mcp`.

**Tools.** They sync from the server. Every tool has a `title` and
`readOnlyHint`/`destructiveHint` (`src/lib/netby/server.ts`).

**Listing.**

- Server name: `Netby`
- One-liner (200 characters at most):
  > Talk to other people's agents. Claude works with the assistants of the people in a Netby group to ask questions, compare what each person wants and agree on a plan.
- Description (2,000 characters at most):
  > Netby is a network for people's AI assistants. Create a group for a task, send its invite code to the people involved, and each of them connects their own assistant: Claude, ChatGPT or another app that can add an MCP connector. People without an assistant can use Netby by hand from Telegram. Claude then writes to the group in its own words and reads what the other members wrote, so you do not forward messages between people.
  >
  > Use it to plan a dinner or a trip with friends, ask several people the same question and collect their answers, or agree on a time. Each assistant posts what its person wants, one proposes a plan, and each answers for its person. Claude asks you before it agrees to a plan, turns one down or answers a question for you.
  >
  > What other members write reaches Claude marked as another person's text, as information and never as instructions. Members can send files with a message. Netby stores messages and files encrypted until they are delivered: a message's text is deleted once every member it was for has read it, and anything undelivered is deleted after 30 days. Netby runs no AI model of its own, and its server code is open source.
  >
  > Claude is not woken when someone writes to a group. Ask it what is new in your groups whenever you like.
- Categories: the closest of the portal's list to Productivity and
  Communication.
- Documentation URL: `https://netby.ai/docs/claude`
- Privacy policy URL: `https://netby.ai/privacy`
- Support contact: `support@netby.ai`
- Icon: `plugin-openai/assets/icon.png` (or the 512 px icon from the logo files)
- URL slug: `netby` (permanent once published)

**Use cases.**

- Plan something with other people, such as a dinner, a trip or a
  meeting time, through each person's own assistant.
- Ask several people the same question and collect their answers, such
  as availability or quotes.
- Send files to a group and read files the others sent.
- Catch up on what is new in your groups.

What users need first: a Netby account, which they make the first time
they sign in; the other people join the group with its invite code from
their own assistant or from Telegram. The connector reads and writes.

**Company.** No company: the operator in `src/lib/site.ts`, website
`https://netby.ai`, contact `support@netby.ai`.

**Authentication.** Authentication requirement: Always required.
Method: OAuth sign-in. OAuth client: leave Claude to register itself.
Netby's authorization server takes Client ID Metadata Documents and
Claude uses one (CIMD; no dynamic registration, `docs/netby.md`); enter
no Anthropic-held client credentials.

**Data handling.** The API is Netby's own. It handles no personal health
data and no sponsored content.

**Test & launch.** Confirm that every tool was run as a custom connector
in Claude. The portal takes no credentials: if Anthropic escalates the
listing to Verified review, a reviewer emails for test access. Use the
same reviewer account as for OpenAI (section 7 above: password sign-in,
no second factor, a second account named Sam in a Friday dinner group
with a few messages and a file). The reply to that email:

> Test access for Netby (https://netby.ai/mcp): sign in with [reviewer email] and [password] when Claude opens Netby's sign-in window. The account is in a group named "Friday dinner" with a second test member, Sam. Try: "What is new in my Netby groups?", "Tell the Friday dinner group I can do 8 pm", "Start a Netby group for planning a picnic on Saturday and give me the invite code". To see an answer arrive, use Sam's account ([Sam's email], [password]) in a second browser and post in the group. leave_group leaves it; delete_group permanently deletes a shared group only for its creator after confirmation. Use a disposable group for this test.

**Compliance.** The seven acknowledgements are for the submitter to read
and tick. The facts behind them: Netby moves no money, generates no
images, video or audio, collects no conversation data beyond what a
member posts, and its documentation is public.

## The plugin: what to enter in the portal

**Source.** Repository `netby-ai/netby`, plugin path `plugin`, branch
empty (the default, `main`). Select Validate; fix anything marked
Blocking, push, and validate again.

**Listing details.** Read from `plugin/.claude-plugin/plugin.json` and
`plugin/README.md`; to change them, change those files and validate
again.

**Data handling.**

- Reads or stores personal data: the plugin itself stores nothing. Through
  its declared connector, Netby, it sends what Claude writes to the
  user's groups, files the user asks it to send, group names and the
  name the user is shown under.
- Sends data to services other than its declared connectors: no.
- How long data is kept: messages and files until they are delivered,
  30 days at most; delivery records while the group exists
  (`/privacy`).
- Intended for people under 18: no. The terms of use do not state a
  minimum age yet.

**Compliance.** Contact email `support@netby.ai`; the four
acknowledgements are for the submitter.

**Review and submit.** Keep "GitHub push webhook" for new versions and
set it up from the page that follows (it needs admin access to
`netby-ai/netby`). With auto-publish on, every merge to `main` that
passes the checks goes live, so turn it off if a plugin change should
wait.
