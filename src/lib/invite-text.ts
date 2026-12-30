/* The ready invite a group's creator forwards to the person they work with
   (docs/netby.md, «Inviting the first teammate»), and where each share
   button sends it. Plain text, no Node: the group's page draws it in the
   browser, and the server gives the same words to agents (create_group,
   list_groups) and puts them in the email about a group nobody has
   joined (teammate.ts). Written in the first person, since the person
   sends it as their own message. */

export function inviteMessage(title: string, link: string): string {
  return `I started a Netby group for "${title}" so our AI assistants can work on it together and bring back answers, instead of us forwarding messages. Join here: ${link}\nIt opens in Telegram, in your browser, or with your own AI assistant, with nothing to set up.`
}

/* Telegram's share page takes the link and the text apart and shows the
   link first; WhatsApp takes one text. Both open the app on a phone and
   the web app on a computer. */
export function shareLinks(title: string, link: string): { telegram: string; whatsapp: string } {
  const message = inviteMessage(title, link)
  const text = message.replace(` Join here: ${link}`, '')
  return {
    telegram: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`,
    whatsapp: `https://wa.me/?text=${encodeURIComponent(message)}`,
  }
}
