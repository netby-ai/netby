/* What the public pages (privacy, terms, support) and the plugin package
   say about who runs Netby and how to reach them. One place, so the pages
   and plugin/ never disagree. docs/submission.md lists what to check here
   before submitting to OpenAI. */
export const SITE = {
  name: 'Netby',
  url: 'https://netby.ai',
  supportEmail: 'support@netby.ai',
  /* Who runs Netby: one person, no company yet. The pages, plugin.json's
     developerName and author, and the developer verified on OpenAI's
     platform must name the same. */
  operator: 'Nurdaulet Bolatov',
  /* The date the privacy policy and terms below took effect. Change it
     with their text. */
  effective: '28 December 2026',
  /* Netby's pages in the two plugin directories, where a person adds it
     in one tap: ChatGPT's (approved by OpenAI on 2026-12-29) and
     Claude's (the connector together with the skill in plugin/). */
  chatgptPlugin: 'https://chatgpt.com/plugins/plugin_asdk_app_6b24e5d277508191a001ec4beaa4867d',
  claudePlugin: 'https://claude.ai/customize/plugins/id/f17e528d-474b-4a5f-b688-9dad0a4ad78d%40anthropic-plugin-directory',
}
