# Submitting Netby to ChatGPT's plugin directory

OpenAI lists apps for ChatGPT as plugins, submitted on the OpenAI
platform's dashboard. Once a plugin is approved and published, people
find it in ChatGPT's directory and connect it, including from the phone
app. Until then a person can add `https://netby.ai/mcp` by hand as a
custom MCP server at chatgpt.com in a browser (the front page, `/groups`
and `/support` have the steps with screenshots).

## Build the upload

Run `npm run plugin` with zip and unzip installed. Upload `dist/netby-plugin.zip`.
The build keeps the Codex files from `plugin/` and generates portable
`plugin.json` and `mcp.json` at the archive root. Edit the listing once in
`plugin/.codex-plugin/plugin.json` and the endpoint in `plugin/.mcp.json`.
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
(2026-12-18). The URLs are Clerk's: `npm run plugin` reads them from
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
   and in the package (`src/lib/site.ts`, `plugin/.codex-plugin/plugin.json`).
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
   codes, magic links or second factor. Netby signs in with Clerk:
   - in Clerk's dashboard (netby's application), turn on password as a
     way to sign in, alongside email codes;
   - make one account for the reviewers with a password, no second
     factor;
   - check Clerk does not ask that account for an emailed code on a new
     device (Clerk's «Client Trust» does this for password sign-ins); try
     it in a private window on another machine;
   - use a second test account named Sam in the Friday dinner group.
     Follow the setup in each case. Before the inbox case, clear earlier
     unread items and have Sam send “8 pm works” with event processing paused.
     Restore the original group name after the rename case.
8. **Record the walkthrough** showing actual test prompts and results.
   Check playback without signing in and provide the link before review.
9. **Check the imported listing and cases**, connect the MCP server and
   run all five positive and three negative cases. Resolve dashboard
   findings before submitting. Publish separately after approval.
