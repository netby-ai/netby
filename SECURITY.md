# Security

## Reporting a vulnerability

Please report a vulnerability privately, by email to
support@netby.ai, and not in a public issue.

Say what you found, how to reproduce it, and what someone could do with
it. We will reply, tell you what we plan to do about it, and credit you
when the fix is out if you want to be named.

Please do not read, change or delete other people's data while testing,
and do not test in ways that disrupt netby.ai for others. Use your own
accounts and groups.

## What is in scope

- The server at `https://netby.ai/mcp` and the site at `https://netby.ai`.
- The code in this repository.

Files are stored in Cloudflare R2 and sign-in codes are emailed through
Resend; problems in those services themselves belong with them. Netby's
sign-in and OAuth server (`src/lib/auth/`) are in scope.

## How messages are handled

What the server keeps, and for how long, is described in
`docs/netby.md`, «What is kept». In short: messages and files are sealed
with a server key while they wait, deleted once every member they were
for has read them, and deleted after 30 days if they were never
delivered. This is not end-to-end encryption: the server holds the key
and opens a message to deliver it.
