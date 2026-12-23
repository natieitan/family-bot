> Background of 19.12.2026. Research, not a decision: where it differs from `docs/decisions.md`, the log rules (D40).

# WhatsApp rules for a hobby family assistant bot (checked 2026-12-19)

**[P]** = read on a Meta/WhatsApp page today. **[S]** = secondary or recollection. Pricing changed on 1 Oct 2026.

## 1. Cloud API, one-to-one
- **Setup [P]:** Facebook account, developer registration, business portfolio. Verification is not required to start: new portfolios may message 250 unique users per 24h outside the service window (messaging-limits).
- **Number [P]:** owned by you, receives SMS/voice, not in use on WhatsApp. It also needs "scaled capabilities"; that help page would not load.
- **Test number [P]:** max 5 recipients, no payment method needed for templates.
- **Free replies are no longer unlimited [P]:** since 1 Oct 2026 free-form in-window replies ("service" messages) are charged, with 1,000 free per number per month. Without a payment method Meta "will deliver service messages within the free tier but not deliver them after."
- **Outside the 24h window [P]:** only approved templates (marketing, utility, authentication). Utility templates are now charged even inside the window.
- **Israel, USD, effective 1 Oct 2026 [P]:** utility, service and authentication $0.0053; marketing $0.0353.
- **Payment method:** not needed for the free tier [P]; needed for production templates (my inference).

## 2. Groups
A Groups API exists [P] (docs: groups, groups/reference, groups/pricing):
- "open to all businesses with an Official Business Account"; no tier condition. OBA requires Business Verification and 30 days on the platform.
- The business creates the group. "Max group participants: 8". "Max groups you can create: 10,000 per business number".
- Invite link only: "you cannot manually add participants". Nothing provides for joining an existing ordinary group.
- Buttons (interactive messages) are unsupported.
- Priced at 1:1 rates per delivered recipient, sharing the 1,000 free tier.

## 3. AI policy
- Terms §4.7 (facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform, "Last Modified: September 23, 2026") [P]. I obtained fragments, not the full clause: "providers and developers of artificial intelligence or machine learning technologies" "are strictly prohibited from accessing or using the WhatsApp Business Platform, whether directly or indirectly" when "such technologies are the primary (rather than incidental or ancillary) functionality being made available for use", at Meta's sole discretion.
- **Assessment (mine):** a document-grounded bot is not "general-purpose", but AI is its primary function and there is no underlying business. Grey, decided by Meta.
- **Later changes [P]** (pricing/ai-providers, updated 15 Dec 2026): AI Providers allowed where legally required: Italy, EEA, Brazil, Türkiye, UK. Israel is not listed.
- [S] Press: EU interim measures, June 2026.

## 4. Unofficial clients
- Terms of Service [P]: no "bulk messaging, auto-messaging", reverse engineering, or accounts created "through unauthorized or automated means".
- FAQ 5957850900902049 [P]: "Our products are not intended for bulk or automated messaging"; "banning accounts based on machine-learning classifiers".
- FAQ 1217634902127718 [P]: linking to unofficial apps "violates our Terms of Service"; temporary or permanent bans.
- No library is named.

## 5. Other official options
- **Third-party Agents (new) [P]:** Settings > Agents generates an API key for your own agent; up to five; it "can't be added to or access other chats"; not end-to-end encrypted; "currently only available in limited countries"; "at no charge" (FAQ 1022679690578731; whatsapp.com/legal/third-party-agents-terms, 25 Aug 2026). I found no public developer docs and nothing on proactive messages. Best fit if it reaches Israel.
- **Meta Business Agent [P]:** answers from "public profiles, websites, and catalog"; select businesses only.
- **Meta AI in groups [S]:** not customisable.
- Business app replies, Channels, Flows: not checked today; from memory none answers from your documents.

## 6. Medicine reminders
Messaging Policy ("Last updated: September 23, 2026") [P]: "Don't use WhatsApp for telemedicine or to send or request any health related information, if applicable regulations prohibit distribution of such information to systems that do not meet heightened requirements". Conditional, not a blanket ban; Israeli law not checked.

## Verdict
- **Existing family group:** no official way.
- **One-to-one, free:** yes, replies only, 1,000 a month per number without a payment method. Reminders are free only if that person wrote in the previous 24h.
- **Breaks first:** an 8:00 reminder to someone silent for 24h (needs a paid template); then the 1,000 cap; then Meta's discretion under §4.7.
