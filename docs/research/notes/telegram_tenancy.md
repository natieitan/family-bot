# Telegram-native tenancy (one bot, many groups) and passwordless web identity

Reading conventions used in every section:
- **[OFFICIAL, read 2026-12-19]** = text I pulled from the live official page today (core.telegram.org), quoted or closely paraphrased. The Bot API page showed **Bot API 10.5, November 22, 2026** as the latest entry; the Mini Apps page changelog's latest entry was Bot API 10.1 (June 11, 2026). The features, FAQ, links and login pages show no page date.
- **[SECONDARY]** = third-party docs or source code read today.
- **[RECOLLECTION]** = my own prior knowledge, not re-verified today. These are placed under Inferences or Gaps, never under Cited Findings.

---

## 1. How group bots scope data per chat, and what the Bot API guarantees about chat ids

### Takeaway
The standard pattern is "chat_id is the tenant key": every row or state bucket is keyed by the chat the update came from, and the only identity event to handle is the one-time group to supergroup migration, where the id changes and the bot is told both the old and the new id. A bot learns it was added to or removed from a group through `my_chat_member`, which is delivered by default.

### Cited Findings
- **[OFFICIAL]** Chat id type: "Unique identifier for this chat. This number may have more than 32 significant bits and some programming languages may have difficulty/silent defects in interpreting it. But it has at most 52 significant bits, so a signed 64-bit integer or double-precision float type is safe for storing this identifier." — [Bot API, Chat](https://core.telegram.org/bots/api#chat)
- **[OFFICIAL]** `migrate_to_chat_id` (Message field): "The group has been migrated to a supergroup with the specified identifier." `migrate_from_chat_id`: "The supergroup has been migrated from a group with the specified identifier." — [Bot API, Message](https://core.telegram.org/bots/api#message)
- **[OFFICIAL]** The same new id is also returned in an error response: `ResponseParameters.migrate_to_chat_id` "The group has been migrated to a supergroup with the specified identifier." So a send to a stale id fails but tells the bot the new id. — [Bot API, ResponseParameters](https://core.telegram.org/bots/api#responseparameters)
- **[OFFICIAL]** `my_chat_member`: "The bot's chat member status was updated in a chat. For private chats, this update is received only when the bot is blocked or unblocked by the user." — [Bot API, Update](https://core.telegram.org/bots/api#update)
- **[OFFICIAL]** `chat_member` (other people's status changes) is opt-in: "The bot must be an administrator in the chat and must explicitly specify \"chat_member\" in the list of allowed_updates to receive these updates." And the default `allowed_updates` is "all update types except chat_member, message_reaction, and message_reaction_count". So `my_chat_member` arrives by default; `chat_member` does not. — [Bot API, Update / setWebhook](https://core.telegram.org/bots/api#setwebhook)
- **[OFFICIAL]** `ChatMemberUpdated` carries `chat`, `from` ("Performer of the action, which resulted in the change"), `date`, `old_chat_member`, `new_chat_member`. The `from` field therefore names the person who added the bot. — [Bot API, ChatMemberUpdated](https://core.telegram.org/bots/api#chatmemberupdated)
- **[OFFICIAL]** Whether the bot can be added to groups at all is a bot-level switch: BotFather `/setjoingroups`; the features page says all bots must handle direct messages but bots not designed for groups can disable group adds. `getMe` exposes `can_join_groups` ("True, if the bot can be added to groups") and `can_read_all_group_messages` ("True, if privacy mode is disabled for the bot"). — [Bot features](https://core.telegram.org/bots/features); [Bot API, getMe](https://core.telegram.org/bots/api#getme)
- **[OFFICIAL]** New in Bot API 10.5 (Nov 22, 2026): "Added the method setMySettings, allowing bots to change their settings, including inline mode settings, privacy mode, the ability to be added to groups…" with parameters `can_join_groups` ("Pass True to allow adding the bot to groups or False to disallow it") and `can_read_all_group_messages` ("Pass True to disable privacy mode for the bot or False to enable it"). These no longer require a BotFather chat. — [Bot API changelog / setMySettings](https://core.telegram.org/bots/api#recent-changes)
- **[OFFICIAL]** A bot can remove itself from a group: `leaveChat` "Use this method for your bot to leave a group, supergroup or channel." Useful for an allow-list ("leave any group that is not registered"). — [Bot API, leaveChat](https://core.telegram.org/bots/api#leavechat)
- **[SECONDARY]** python-telegram-bot builds the pattern into the framework: `chat_data` is "managed per chat instead of every user", "the chat_data dicts are stored per chat id", while `bot_data` is "a single dictionary for your bot" (global). On migration, the wiki tells you to catch `filters.StatusUpdate.MIGRATE` and call `application.migrate_chat_data(message=message)`, registering that handler first. It warns that Telegram sends the migration update twice (the second with `from_user` = GroupAnonymousBot): "Just ignore the second update." It also notes a `ChatMigrated` error gives only the new id, not the old one. — [PTB wiki: Storing bot, user and chat related data](https://github.com/python-telegram-bot/python-telegram-bot/wiki/Storing-bot,-user-and-chat-related-data)
- **[SECONDARY]** A mature open-source group-management bot (PaulSonOfLars/tgbot, the ancestor of the "Rose"/"Marie" family) keys every feature table by chat: `class Notes` has `chat_id = Column(String(14), primary_key=True)` plus `name` as a composite primary key, and each SQL module exposes `migrate_chat(old_chat_id, new_chat_id)` that rewrites `chat_id` on all rows. — [tgbot notes_sql.py](https://github.com/PaulSonOfLars/tgbot/blob/master/tg_bot/modules/sql/notes_sql.py)

### Inferences
- For a family bot the tenant table can be as small as `tenants(chat_id PK, title, added_by_user_id, status, created_at)`, with every document, reminder and Q&A row carrying `chat_id`. A migration handler that rewrites `chat_id` in every table (as tgbot does) is the only "identity maintenance" needed.
- An internal surrogate tenant id (a UUID with `chat_id` as a unique, updatable attribute) makes the migration a one-row update instead of a multi-table rewrite, and gives a stable key for web URLs and storage folders. This is my design suggestion, not something an official page prescribes.
- `my_chat_member` is the natural onboarding trigger: `new_chat_member.status` going to `member`/`administrator` means "create or reactivate tenant"; `left`/`kicked` means "deactivate, stop reminders". `from` gives the adder, a reasonable default "family owner".
- **[RECOLLECTION]** Basic groups have negative ids; supergroups and channels have ids of the form `-100xxxxxxxxxx`. I could not find this stated on the Bot API page today (a text search for the `-100` convention returned nothing), so treat it as widely known convention, not a documented guarantee. Never parse meaning out of the number; store it as a signed 64-bit integer or string.
- **[RECOLLECTION]** Migration from basic group to supergroup is triggered by ordinary admin actions (making history visible to new members, setting a public username, enabling topics, granular admin rights, growing large). New groups created in current apps often start as basic groups, so a family group can migrate at any time; the handler is not optional.

### Gaps
- No official statement today of how many groups a single bot may be in; I found no documented cap.
- I did not verify today which exact user actions trigger migration; see recollection above.

---

## 2. Privacy mode: exactly what a bot receives in a group

### Takeaway
With privacy mode on (the default) and the bot as an ordinary member, it gets only commands addressed to it, replies to its messages, messages sent via it, and service messages. A bot that is a group administrator, or has privacy mode disabled, receives every message except those from other bots. Notably, a plain @mention is **not** on the official list.

### Cited Findings
- **[OFFICIAL]** Features page, verbatim: "By default, all bots added to groups run in Privacy Mode and only see relevant messages and commands:
  - Commands explicitly meant for them (e.g., /command@this_bot).
  - General commands (e.g. /start) if the bot was the last bot to send a message to the group.
  - Inline messages sent via the bot.
  - Replies to any messages implicitly or explicitly meant for this bot.

  All bots will also receive, regardless of privacy mode:
  - All service messages.
  - All messages from private chats.
  - All messages from channels where they are a member." — [Bot features, Privacy Mode](https://core.telegram.org/bots/features#privacy-mode)
- **[OFFICIAL]** Same section: "Privacy mode is enabled by default for all bots, except bots that were added to a group as admins (bot admins always receive all messages). It can be disabled so that the bot receives all messages like an ordinary user (the bot will need to be re-added to the group for this change to take effect). We only recommend doing this in cases where it is absolutely necessary for your bot to work. In most cases, using the force reply option for the bot's messages should be more than enough." And: "Users can always see a bot's current privacy setting in the list of group members." — [Bot features, Privacy Mode](https://core.telegram.org/bots/features#privacy-mode)
- **[OFFICIAL]** FAQ, verbatim: "1. All bots, regardless of settings, will receive: All service messages. All messages from private chats with users. All messages from channels where they are a member. 2. Bot admins and bots with privacy mode disabled will receive all messages except messages sent by other bots. 3. Bots with privacy mode enabled will receive: Commands explicitly meant for them (e.g., /command@this_bot). General commands from users (e.g. /start) if the bot was the last bot to send a message to the group. Messages sent via this bot. Replies to any messages implicitly or explicitly meant for this bot." — [Bots FAQ](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get)
- **[OFFICIAL]** FAQ: "each particular message can only be available to one privacy-enabled bot at a time… Replies have the highest priority." — [Bots FAQ](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get)
- **[OFFICIAL]** The features page now also describes a Bot-to-Bot Communication Mode in which bots with admin rights or privacy mode disabled can receive other bots' messages; the FAQ still says bots do not see other bots' messages. The two pages are not fully aligned. — [Bot features](https://core.telegram.org/bots/features); [Bots FAQ](https://core.telegram.org/bots/faq)

### Inferences
- A family assistant that must read every dropped document or free-text question in the group needs one of: (a) be made a group admin, (b) privacy mode disabled at bot level, or (c) a "reply to the bot / use a command" interaction style. Option (a) is per-group and visible; option (b) is global for all groups and requires re-adding the bot to groups it was already in.
- Documents sent to the group without a reply or command are ordinary messages, so a privacy-mode, non-admin bot will not see them. For a document-collecting bot this is the single most important onboarding fact: the "add bot" link should ask for admin (see section 3) or the bot must run with privacy mode off.
- Because the list on both official pages does not include @mentions, do not design around "mention the bot to ask a question" unless the bot is admin or privacy mode is off. **[RECOLLECTION]** Many developers report that mentions do not reach privacy-mode bots; that matches the official list.

### Gaps
- Neither page says whether captions on media count as "commands explicitly meant for them" when the caption is `/cmd@bot`; untested.

---

## 3. Deep links: `?start=`, `?startgroup=`, `&admin=`, and one-tap group onboarding

### Takeaway
One link can make a user pick a group, add the bot (optionally as admin with named rights) and deliver a payload of up to 64 characters to the bot inside that group, which is enough to bind the group to a pre-created "space" token.

### Cited Findings
- **[OFFICIAL]** "A-Z, a-z, 0-9, _ and - are allowed. We recommend using base64url to encode parameters with binary and other types of content. The parameter can be up to 64 characters long." — [Bot features, Deep Linking](https://core.telegram.org/bots/features#deep-linking)
- **[OFFICIAL]** Private chat: `https://t.me/your_bot?start=airplane` produces the message `/start airplane`. Groups: `https://t.me/your_bot?startgroup=spaceship`: "Following a link with this parameter prompts the user to select a group to add the bot to – the resulting update will contain text in the form: /start@your_bot spaceship". — [Bot features, Deep Linking](https://core.telegram.org/bots/features#deep-linking)
- **[OFFICIAL]** The page explicitly names the account-linking use: the parameter "could be a command that launches the bot – or an authentication token to connect the user's Telegram account to their account on another platform." — [Bot features, Deep Linking](https://core.telegram.org/bots/features#deep-linking)
- **[OFFICIAL]** Client-side spec: `t.me/<bot_username>?startgroup=<parameter>&admin=<permissions>` (or `?startgroup&admin=…`). `parameter`: "Start parameter, only for group links, up to 64 base64url characters: if provided and the bot_username is indeed a bot, messages.startBot with the appropriate parameter should be invoked after adding the bot to the group." — [API deep links, Group/channel bot links](https://core.telegram.org/api/links#groupchannel-bot-links)
- **[OFFICIAL]** With `admin`: client should "Bring up a dialog selection of groups where the user can add/edit admins… If the bot is already an admin of the group, combine existing admin rights with the admin rights in admin… Add the bot as admin/modify admin permissions to the new rights". Values are joined with `+`: `change_info`, `post_messages`, `edit_messages`, `delete_messages`, `restrict_members`, `invite_users`, `pin_messages`, `manage_topics`, `promote_members`, `manage_video_chats`, `anonymous`, `manage_chat`, `post_stories`, `edit_stories`, `delete_stories`, `manage_direct_messages`, `manage_tags`. — [API deep links](https://core.telegram.org/api/links#groupchannel-bot-links)
- **[OFFICIAL]** For private-chat `start` links the Start button is shown "even if the user has already started the bot", so a start link works for returning users too. — [API deep links, Bot links](https://core.telegram.org/api/links#bot-links)

### Inferences
- Zero-registration onboarding: publish `https://t.me/<bot>?startgroup=join&admin=delete_messages+pin_messages` (any minimal rights). One tap, the user picks their family group, the bot becomes admin (so it sees all messages, section 2), receives `/start@bot join` and a `my_chat_member` update, and creates the tenant from `chat.id`. No web sign-up exists at all; the group *is* the account.
- Binding to a pre-created space: generate a random single-use token (for example 22 base64url characters = 128 bits, well under 64), put it in `?startgroup=<token>`, and when `/start@bot <token>` arrives in a group, attach that `chat.id` to the pre-created space and burn the token.
- The payload is not secret from the user and anyone can type `/start@bot <anything>` manually in any group, so a `startgroup` payload must be treated as a claim: validate it against stored single-use tokens and check the sender is a group admin (section 4) before binding.
- The `admin` dialog only lists groups where the tapping user may add admins, which itself filters onboarding to people with authority in the group.

### Gaps
- Official pages do not state what happens to the payload when the bot is already in the chosen group; **[RECOLLECTION]** the `/start@bot payload` message is still sent, but I did not verify today.
- Minimum admin rights needed purely to "receive all messages" are not stated; **[RECOLLECTION]** any admin status suffices, regardless of which rights are ticked.

---

## 4. Who can be trusted as the group's "owner"; restricting settings to admins

### Takeaway
Telegram itself answers "is this user an admin or the creator of this chat" through `getChatMember` / `getChatAdministrators`, so a bot needs no role table of its own. The two traps are anonymous admins (the message's `from` is a placeholder) and the caveat that `getChatMember` is only guaranteed for other users when the bot is an admin.

### Cited Findings
- **[OFFICIAL]** `getChatAdministrators`: "Use this method to get a list of administrators in a chat. Returns an Array of ChatMember objects." Parameter `return_bots`: "By default, bots other than the current bot are omitted." — [Bot API, getChatAdministrators](https://core.telegram.org/bots/api#getchatadministrators)
- **[OFFICIAL]** `getChatMember`: "Use this method to get information about a member of a chat. The method is only guaranteed to work for other users if the bot is an administrator in the chat." — [Bot API, getChatMember](https://core.telegram.org/bots/api#getchatmember)
- **[OFFICIAL]** `ChatMemberOwner`: "Represents a chat member that owns the chat and has all administrator privileges." `status` is "always “creator”"; `is_anonymous`: "True, if the user's presence in the chat is hidden". `ChatMemberAdministrator` has the same `is_anonymous` field. — [Bot API, ChatMemberOwner](https://core.telegram.org/bots/api#chatmemberowner)
- **[OFFICIAL]** Anonymous admins: `sender_chat` is "Sender of the message when sent on behalf of a chat. For example, the supergroup itself for messages sent by its anonymous administrators… For backward compatibility, if the message was sent on behalf of a chat, the field from contains a fake sender user in non-channel chats." `author_signature` may hold "the custom title of an anonymous group administrator". — [Bot API, Message](https://core.telegram.org/bots/api#message)
- **[OFFICIAL]** Command menus are cosmetic, not access control: the features page says updates do not carry a command's scope and "Your backend should always verify that received commands are valid" (and check authorization regardless of scope). — [Bot features, Commands](https://core.telegram.org/bots/features#commands)
- **[SECONDARY]** tgbot's admin gate is a three-line check used as a decorator on every settings command: `member = chat.get_member(user_id); return member.status in ('administrator', 'creator')` (private chats and configured sudo users pass automatically). — [tgbot chat_status.py](https://github.com/PaulSonOfLars/tgbot/blob/master/tg_bot/modules/helper_funcs/chat_status.py)
- **[SECONDARY]** The gotgbot library detects an anonymous admin by `sender_chat.id == chat.id` in a non-channel chat (`IsAnonymousAdmin`), separately from a linked/anonymous channel sender. — [gotgbot sender.go](https://github.com/PaulSonOfLars/gotgbot/blob/v2/sender.go)

### Inferences
- Policy that fits a family bot: reading/asking is allowed to any group member (the message arriving in the group is itself proof of membership); destructive or configuration actions (delete documents, change settings, export, unlink) require `status in {creator, administrator}` checked live with `getChatMember(chat_id, from.id)`; the most sensitive (delete the whole space) can require `creator`.
- Making the bot an admin (section 3) also makes `getChatMember` reliable for other users, which the web side needs (section 5).
- Anonymous admin: if `sender_chat.id == chat.id`, the sender is certainly an admin of that group (only admins can post as the group), so the admin check can pass, but the bot cannot know *which* admin. For family groups this is rare; a simple rule is "treat as admin for group commands, but cannot use identity-bound features (web login)".
- **[RECOLLECTION]** The placeholder user in `from` is @GroupAnonymousBot with id 1087968824; channel-forwarded posts use id 777000. The PTB wiki read today confirms the name GroupAnonymousBot appears as `from_user` in such updates; the numeric ids were not re-verified on an official page.
- **[RECOLLECTION]** In basic (non-super) groups there used to be an "all members are administrators" mode; tgbot's code still checks `chat.all_members_are_administrators`, a field long removed from the Bot API. Do not rely on it.
- Caching admin lists is common in big moderation bots to save API calls; at family scale a live `getChatMember` per settings command is fine and avoids stale-permission bugs.

### Gaps
- No official guidance on admin-list caching lifetimes.
- Ownership transfer of a group changes who is `creator`; if the bot stores "owner user id" at onboarding it will go stale. Prefer live checks.

---

## 5. Web identity without passwords: Login Widget (now OIDC), Mini Apps `initData`, `LoginUrl` buttons

### Takeaway
All three mechanisms give the server a Telegram user id it can cryptographically trust with no password or account table; combining that id with a live `getChatMember(group, user)` check turns "member of the family group" into the entire authorization model. The important limits: a Mini App opened from a group does **not** receive the group's chat id (only an opaque `chat_instance`), `web_app` buttons work only in private chats, and the classic Login Widget page has been replaced by an OpenID Connect flow, with the old hash-based widget moved to an archived "legacy" page.

### Cited Findings

#### 5a. Telegram Login for websites (current: OIDC; legacy: hash widget)
- **[OFFICIAL]** `core.telegram.org/widgets/login` now redirects to `core.telegram.org/bots/telegram-login`, titled "Log In With Telegram". It documents a Telegram Login JS library plus a standard OpenID Connect Authorization Code flow with PKCE, and says: "The legacy iframe-based JavaScript widget documentation is archived here" (linking `/widgets/login-legacy`). — [Log In With Telegram](https://core.telegram.org/bots/telegram-login)
- **[OFFICIAL]** Setup: in @BotFather open the bot, choose Login Widget, and add Allowed URLs: "This includes the website origins where you embed the login widget (e.g., https://example.com) and specific redirect URIs for your OIDC flow (e.g., https://example.com/auth/callback). You can register multiple URLs". BotFather then shows a Client ID and Client Secret. "Telegram will only process logins or redirect users using your pre-registered URLs." — [Log In With Telegram](https://core.telegram.org/bots/telegram-login)
- **[OFFICIAL]** Endpoints: discovery `https://oauth.telegram.org/.well-known/openid-configuration`, authorization `https://oauth.telegram.org/auth`, token `https://oauth.telegram.org/token`, JWKS `https://oauth.telegram.org/.well-known/jwks.json`. Scopes: `openid` (required; `sub`, `iss`, `iat`, `exp`), `profile` (`id`, `name`, `preferred_username`, `picture`), `phone` ("User's verified phone number. Requires user consent."), `telegram:bot_access` (lets the bot message the user after login). No separate UserInfo endpoint. — [Log In With Telegram](https://core.telegram.org/bots/telegram-login)
- **[OFFICIAL]** Validation: verify the `id_token` JWT server-side using the JWKS keys; check `iss` = `https://oauth.telegram.org`, `aud` = your bot id, `exp` not passed. Default signing RS256. JS library option `nonce` guards against replay. — [Log In With Telegram](https://core.telegram.org/bots/telegram-login)
- **[OFFICIAL]** Limit: "The telegram-login.js library relies on communicating with a popup window… If your website serves the Cross-Origin-Opener-Policy: same-origin HTTP header… the login process will fail." — [Log In With Telegram](https://core.telegram.org/bots/telegram-login)
- **[OFFICIAL]** Legacy widget (archived page, still online): "send the /setdomain command to @Botfather to link your website's domain to the bot." Data returned: "id, first_name, last_name, username, photo_url, auth_date and hash". Check: "comparing the received hash parameter with the hexadecimal representation of the HMAC-SHA-256 signature of the data-check-string with the SHA256 hash of the bot's token used as a secret key. Data-check-string is a concatenation of all received fields, sorted in alphabetical order, in the format key=<value> with a line feed character ('\n', 0x0A) used as separator". Pseudocode: `secret_key = SHA256(<bot_token>)`; `hex(HMAC_SHA256(data_check_string, secret_key)) == hash`. "To prevent the use of outdated data, you can additionally check the auth_date field". No phone number is in the legacy field list. — [Telegram Login Widget (legacy)](https://core.telegram.org/widgets/login-legacy)

#### 5b. `LoginUrl` inline button (seamless login from a bot message)
- **[OFFICIAL]** "This object represents a parameter of the inline keyboard button used to automatically authorize a user. It serves as a great replacement for the Telegram Login Widget when the user is coming from Telegram. All the user needs to do is tap/click a button and confirm that they want to log in". Sample bot: @DiscussBot. — [Bot API, LoginUrl](https://core.telegram.org/bots/api#loginurl)
- **[OFFICIAL]** `url`: "An HTTPS URL to be opened with user authorization data added to the query string when the button is pressed. If the user refuses to provide authorization data, the original URL without information about the user will be opened. The data added is the same as described in Receiving authorization data. NOTE: You must always check the hash of the received data". `bot_username`: "The url's domain must be the same as the domain linked with the bot." `request_write_access` optional. — [Bot API, LoginUrl](https://core.telegram.org/bots/api#loginurl)
- **[OFFICIAL]** On `InlineKeyboardButton`, `login_url` carries only the restriction "Not supported for ephemeral messages", whereas `web_app` says "Available only in private chats between a user and the bot." So, per the docs, a `login_url` button is not restricted to private chats. — [Bot API, InlineKeyboardButton](https://core.telegram.org/bots/api#inlinekeyboardbutton)

#### 5c. Mini Apps (`initData`)
- **[OFFICIAL]** Validation: send `Telegram.WebApp.initData` to the backend; compare `hash` with "the hexadecimal representation of the HMAC-SHA-256 signature of the data-check-string with the secret key, which is the HMAC-SHA-256 signature of the bot's token with the constant string WebAppData used as a key." Data-check-string = all received fields sorted alphabetically, `key=<value>` joined by `\n`. Pseudocode: `secret_key = HMAC_SHA256(<bot_token>, "WebAppData")`; `hex(HMAC_SHA256(data_check_string, secret_key)) == hash`. "To prevent the use of outdated data, you can additionally check the auth_date field". — [Mini Apps, Validating data](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
- **[OFFICIAL]** Third-party validation without the token: an Ed25519 `signature` over `bot_id:WebAppData\n` + sorted fields (excluding `hash` and `signature`), verified with Telegram's published public key (production key hex `e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d`). — [Mini Apps, Validating data for Third-Party Use](https://core.telegram.org/bots/webapps#validating-data-for-third-party-use)
- **[OFFICIAL]** `initDataUnsafe` must not be trusted; only validated `initData` should be used server-side. — [Mini Apps, WebAppInitData](https://core.telegram.org/bots/webapps#webappinitdata)
- **[OFFICIAL]** `WebAppInitData` fields relevant to groups, verbatim:
  - `chat` (WebAppChat): "An object containing data about the chat where the bot was launched via the attachment menu or the chat to which the join request query was sent. Returned for supergroups, channels and group chats – only for Mini Apps launched via the attachment menu and chat join requests."
  - `chat_type`: "Type of the chat from which the Mini App was opened. Can be either “sender” for a private chat with the user opening the link, “private”, “group”, “supergroup”, or “channel”. Returned only for Mini Apps launched from direct links."
  - `chat_instance`: "Global identifier, uniquely corresponding to the chat from which the Mini App was opened. Returned only for Mini Apps launched from a direct link."
  - `start_param`: "The value of the startattach parameter, passed via link. Only returned for Mini Apps when launched from the attachment menu via link." (also passed as GET parameter `tgWebAppStartParam`)
  - `auth_date`: "Unix time when the form was opened." — [Mini Apps, WebAppInitData](https://core.telegram.org/bots/webapps#webappinitdata)
- **[OFFICIAL]** The same page's launch sections contradict the narrow `start_param` wording above: for the main Mini App (`https://t.me/botusername?startapp=command`) and Direct Link Mini Apps (`https://t.me/botusername/appname?startapp=command`), "If a non-empty startapp parameter is included in the link, it will be passed to the Mini App in the start_param field and in the GET parameter tgWebAppStartParam." — [Mini Apps, Direct Link Mini Apps](https://core.telegram.org/bots/webapps#direct-link-mini-apps)
- **[OFFICIAL]** Direct links work in groups and are chat-aware but chat-blind: "Mini App Bots can be launched from a direct link in any chat… In this mode, Mini Apps can use the chat_type and chat_instance parameters to keep track of the current chat context. This introduces support for concurrent and shared usage by multiple chat members… Mini Apps opened from a direct link have no access to the chat – they can't read messages or send new ones on behalf of the user." — [Mini Apps, Direct Link Mini Apps](https://core.telegram.org/bots/webapps#direct-link-mini-apps)
- **[OFFICIAL]** Buttons: keyboard `web_app` button "Available in private chats only."; inline `web_app` button "Available only in private chats between a user and the bot."; `setChatMenuButton` changes "the bot's menu button in a private chat, or the default menu button" (its `chat_id` is "Unique identifier for the target private chat"). So neither web_app buttons nor the menu button can open a Mini App inside a group. — [Bot API, InlineKeyboardButton / KeyboardButton / setChatMenuButton](https://core.telegram.org/bots/api#setchatmenubutton)
- **[OFFICIAL]** The attachment menu is the only launch mode that hands the Mini App a real `chat` object (id, type, title) for a group, but: "Attachment menu integration is currently only available for major advertisers on the Telegram Ad Platform. However, all bots can use it in the test server environment." Not usable for a hobby bot. — [Mini Apps, Attachment Menu](https://core.telegram.org/bots/webapps#launching-mini-apps-from-the-attachment-menu)
- **[OFFICIAL]** Mini App deep-link syntax: main app `t.me/<bot_username>?startapp=<start_parameter>&mode=<mode>`; named app `t.me/<bot_username>/<short_name>?startapp=<start_parameter>&mode=<mode>`; `mode` = `compact` or `fullscreen`. — [API deep links, Mini app links](https://core.telegram.org/api/links#mini-app-links)
- **[OFFICIAL]** Production Mini App and LoginUrl URLs must be HTTPS; only the test environment allows plain HTTP ("Production links should use HTTPS"). — [Bot features, Dedicated test environment](https://core.telegram.org/bots/features#dedicated-test-environment)
- **[SECONDARY]** A Telegraf mini-apps guide tabulates the same thing: direct-link launches provide `chat_instance`, `chat_type`, `start_param` but not `chat`. — [telegraf-docs mini-apps README](https://github.com/feathers-studio/telegraf-docs/blob/master/examples/mini-apps/README.md)

### Inferences
- **Recommended passwordless pattern for a family space (my synthesis):** the bot posts or pins in the group a link `https://t.me/<bot>/<app>?startapp=<space_token>` (or a `login_url` button to `https://site/space/<space_token>`). When the page opens, the server (1) validates `initData` (or the login hash / id_token), obtaining a trusted `user.id`; (2) maps the token to a `chat_id`; (3) calls `getChatMember(chat_id, user.id)` and admits only `creator/administrator/member` (and `restricted` with `is_member`). Membership in the Telegram group is the login. Removing someone from the group revokes web access at the next check. No per-family account, password or invite system is built.
- `start_param` is chosen by whoever crafts the link; although it sits inside the signed `initData`, the signature only proves "Telegram delivered this value for this user", not that the user belongs to that group. Step (3) is therefore mandatory, and the token need not be secret (it can even be the chat id), though a random token avoids enumerating ids.
- `chat_instance` cannot be used as the tenant key on its own: the docs describe it as an opaque global identifier and give no way to convert it to a `chat_id`. **[RECOLLECTION]** It is the same notion as `CallbackQuery.chat_instance`, so a bot could learn the pairing (chat_id, chat_instance) from a callback button pressed in the group and then recognise later direct-link launches from that group; I did not verify today that the two values are equal for the same chat and user, so treat this as an experiment, not a plan.
- `getChatMember` "is only guaranteed to work for other users if the bot is an administrator", which is a second reason (after privacy mode) to onboard the bot as admin.
- `LoginUrl` button in the group message is the lowest-friction path to a *regular web page in the browser* (tap, confirm once, land on the site already identified), and the docs do not restrict it to private chats. The Mini App path keeps the user inside Telegram with no confirm dialog at all. Either removes the need for the standalone login widget in the common "coming from the group" case; the OIDC login is then only the fallback for someone who types the site address directly.
- After any of the three, the site should mint its own short session cookie and re-check group membership periodically rather than re-validating Telegram data on every request; the `auth_date` freshness window is the developer's choice (the docs only say you "can additionally check" it).
- Phone numbers: the legacy widget and `initData` user object do not include a phone number (field lists above); the new OIDC flow returns one only if the site requests the `phone` scope and the user consents. A family bot never needs to see phone numbers.
- Limits common to all three: the person must have a Telegram account; Mini Apps and LoginUrl buttons exist only inside Telegram clients; the bot token is the HMAC secret for `initData` and legacy login, so a leaked token lets an attacker forge any identity (rotate with BotFather `/token`, and note that rotation invalidates outstanding signatures).

### Gaps
- **Legacy widget status is unclear.** The legacy page is "archived" but still online and the Bot API's `LoginUrl` still describes the legacy data format and hash check. I found no official statement today on whether new bots can still configure `/setdomain`, whether the legacy widget will be switched off, or whether "Allowed URLs" in BotFather's Login Widget section now also governs `LoginUrl` domains. Needs a hands-on check in BotFather.
- I could not see, in text form, exactly how the new OIDC login confirms the user in a desktop browser (enter phone number then confirm in the Telegram app, QR, etc.). **[RECOLLECTION]** The legacy widget asked for the phone number in a popup and sent a confirmation prompt to the user's Telegram app; subsequent logins on that browser were one click.
- The `start_param` field description (attachment menu only) conflicts with the direct-link section (also `startapp`). The direct-link behaviour is what developers rely on in practice **[RECOLLECTION]**, but the official table has not been updated.
- Allowed characters/length of `startapp` are not stated on the links page; **[RECOLLECTION]** community reports say it follows the same `A-Za-z0-9_-` set with a larger length limit (often cited as 512). Unverified; staying within 64 characters is safe.
- Whether a `login_url` button behaves well in basic groups on all clients was not tested.

---

## 6. Limits that matter at small scale

### Takeaway
None of the official limits bind for a handful of families; the ones to design for are 20 messages per minute per group, the 20 MB download ceiling on files users send to the bot, and the fact that a bot has a single update channel (one webhook, or long polling, never both).

### Cited Findings
- **[OFFICIAL]** "In a single chat, avoid sending more than one message per second. We may allow short bursts that go over this limit, but eventually you'll begin receiving 429 errors." "In a group, bots are not be able to send more than 20 messages per minute." "For bulk notifications, bots are not able to broadcast more than about 30 messages per second, unless they enable paid broadcasts". — [Bots FAQ, Broadcasting to Users](https://core.telegram.org/bots/faq#broadcasting-to-users)
- **[OFFICIAL]** Paid broadcasts (up to 1000 msg/s, 0.1 Stars per message over the free 30/s, needing 100,000 Stars balance and 100,000 monthly active users) are the only paid tier; irrelevant here. — [Bots FAQ](https://core.telegram.org/bots/faq#how-can-i-message-all-of-my-bot-39s-subscribers-at-once)
- **[OFFICIAL]** On flood errors the response carries `retry_after`: "In case of exceeding flood control, the number of seconds left to wait before the request can be repeated". The features page adds that code should handle "errors with retry policies and does not depend on hardcoded limit values." — [Bot API, ResponseParameters](https://core.telegram.org/bots/api#responseparameters); [Bot features](https://core.telegram.org/bots/features#dedicated-test-environment)
- **[OFFICIAL]** Files: `getFile` "bots can download files of up to 20MB in size"; link valid "for at least 1 hour". Sending: "Bots can currently send files of any type of up to 50 MB in size"; by multipart upload "10 MB max size for photos, 50 MB for other files"; by URL "5 MB max size for photos and 20 MB max for other types of content". A self-hosted local Bot API server lifts these ("Upload files up to 2000 MB"). "file_ids can be treated as persistent", but "the file_id field is tied to a single bot id". — [Bot API, getFile / Sending files / Local server](https://core.telegram.org/bots/api#getfile); [Bots FAQ](https://core.telegram.org/bots/faq#handling-media); [Bot features](https://core.telegram.org/bots/features#testing-your-bot)
- **[OFFICIAL]** Webhook: `setWebhook` "Whenever there is an update for the bot, we will send an HTTPS POST request to the specified URL… In case of an unsuccessful request (a request with response HTTP status code different from 2XY), we will repeat the request and give up after a reasonable number of attempts." Notes: "You will not be able to receive updates using getUpdates for as long as an outgoing webhook is set up." "Ports currently supported for webhooks: 443, 80, 88, 8443." `max_connections` 1 to 100, default 40. `secret_token` (1 to 256 chars, `A-Z a-z 0-9 _ -`) is echoed in the `X-Telegram-Bot-Api-Secret-Token` header "to ensure that the request comes from a webhook set by you". — [Bot API, setWebhook](https://core.telegram.org/bots/api#setwebhook)
- **[OFFICIAL]** `setWebhook` takes a single `url` for the bot; there is no per-chat or multiple-URL form, and getUpdates is mutually exclusive with it. — [Bot API, Getting updates](https://core.telegram.org/bots/api#getting-updates)
- **[OFFICIAL]** BotFather status alerts apply to "popular bots (~300 requests per minute)"; not relevant at hobby scale. — [Bot features, Status alerts](https://core.telegram.org/bots/features#status-alerts)
- **[SECONDARY]** grammY's flood-control guide: exact limits are "unspecified" and vary; do not pre-throttle, just honour 429 `retry_after` (auto-retry plugin); it repeats the 20/min per group figure and mentions, from non-official sources, about 20 message edits per minute per group. — [grammY: Scaling Up IV: Flood Limits](https://grammy.dev/advanced/flood)

### Inferences
- All tenants share one bot identity, one webhook endpoint and one global send budget; tenant routing happens inside the handler by `chat.id`. Ten families sending a few messages a day are four or more orders of magnitude below the limits.
- The 20/min per-group limit matters for one behaviour only: bulk output into one group (for example replaying 30 reminders or answering with many separate messages). Batch into fewer messages.
- The 20 MB download cap is the real product limit for a document bot: larger PDFs or videos sent to the group cannot be fetched by the cloud Bot API. Either tell the user, or keep only the `file_id` (which is persistent and can be re-sent by the same bot without downloading).
- Since `file_id`s are bound to one bot, moving families to a different bot token later means stored file_ids stop working; store actual file bytes for anything that must survive.
- Because failed webhook deliveries are retried, handlers should be idempotent per `update_id` (otherwise a slow LLM answer can produce duplicate replies in a family's group).

### Gaps
- No official per-method table of rate limits exists; numbers above are the FAQ's approximate guidance.
- I found no official statement of how long Telegram keeps undelivered updates; **[RECOLLECTION]** the Bot API intro says updates are stored up to 24 hours. Not re-verified today.

---

## 7. Pitfalls when a single-group bot becomes multi-group

### Takeaway
The failures are almost all "something was global that should have been per chat": state, configuration, the owner's notification target, command menus, and the assumption that whoever talks to the bot is authorised. Official docs supply the building blocks (command scopes, admin lookups, `my_chat_member`) but, apart from the command-scope warning, the pitfall list below is engineering inference rather than documented guidance.

### Cited Findings
- **[OFFICIAL]** Command scopes: 7 scopes exist (default, all private chats, all group chats, all chat administrators, specific chat, chat administrators of a specific chat, specific chat member). Resolution in groups, first match wins: `botCommandScopeChatMember` → `botCommandScopeChatAdministrators` (administrators only) → `botCommandScopeChat` → `botCommandScopeAllChatAdministrators` (administrators only) → `botCommandScopeAllGroupChats` → `botCommandScopeDefault` (each tried with language_code first). — [Bot API, Determining list of commands](https://core.telegram.org/bots/api#determining-list-of-commands)
- **[OFFICIAL]** Scopes only change what the menu *shows*: updates do not include the scope and "Your backend should always verify that received commands are valid". — [Bot features, Commands](https://core.telegram.org/bots/features#commands)
- **[OFFICIAL]** Anyone can add a bot to any group unless group joins are disabled bot-wide (`/setjoingroups`, or `setMySettings can_join_groups` since Bot API 10.5); there is no official per-group allow-list, only `leaveChat` after the fact. — [Bot features](https://core.telegram.org/bots/features); [Bot API](https://core.telegram.org/bots/api#leavechat)
- **[OFFICIAL]** Changing privacy mode affects existing groups only after "the bot will need to be re-added to the group". — [Bot features, Privacy Mode](https://core.telegram.org/bots/features#privacy-mode)
- **[SECONDARY]** PTB separates `bot_data` (one global dict) from `chat_data` (per chat id) precisely so global and per-chat state are not mixed, and documents the migration handler as something you must add yourself. — [PTB wiki](https://github.com/python-telegram-bot/python-telegram-bot/wiki/Storing-bot,-user-and-chat-related-data)
- **[SECONDARY]** tgbot shows the two idioms a multi-group bot converges on: a `chat_id` column in every table with a `migrate_chat` function per module, and a `SUDO_USERS`/owner list that is global and separate from per-chat admins. — [tgbot source](https://github.com/PaulSonOfLars/tgbot/tree/master/tg_bot/modules)

### Inferences
Checklist derived from the findings (my reasoning, not quoted from a source):
- **Hard-coded chat id.** A single-family bot usually has `FAMILY_CHAT_ID` or `ALLOWED_CHAT_ID` in config, used both as a filter ("ignore other chats") and as the destination for scheduled reminders. Both must become lookups by tenant.
- **Global state.** In-memory dicts, a single SQLite file with no `chat_id` column, a single vector index or documents folder, a single LLM conversation history, a single "last uploaded document" variable. Every store needs a tenant key, and retrieval (RAG) must filter by it *in the query*, not after the fact; cross-family leakage of documents is the worst possible failure for this product.
- **Per-user conversation state in groups.** State keyed by `user_id` alone leaks between groups when one person is in two family groups (for example grandparents); key by `(chat_id, user_id)`.
- **Private chat ambiguity.** In a DM with the bot there is no group context. A user in two families must pick one, or DMs must be bound to a default tenant (set by a `?start=<token>` deep link from the group).
- **Owner alerts and admin commands.** Error reports and "new document" notifications that went to "the owner" must be split into operator alerts (the developer, global) and family alerts (the group). Developer-only commands must check a global operator id, not "is admin in this chat", since every family's admin is an admin in their own chat.
- **Scheduler jobs.** Reminder jobs must carry `chat_id` and be cancelled when `my_chat_member` shows the bot was removed; otherwise sends fail forever (403) and can eat the global budget.
- **Migration.** Without a `migrate_to_chat_id` handler a family silently "loses" its data the day the group becomes a supergroup.
- **Uninvited groups.** Since anyone can add the bot, an unknown group will start consuming LLM/API cost. Gate tenant creation with an invite token (`startgroup=<token>`) or an operator approval step, and `leaveChat` otherwise.
- **Command menus.** Use `BotCommandScopeAllGroupChats` for member commands and `BotCommandScopeAllChatAdministrators` for settings, and `BotCommandScopeChat` on the operator's own DM for operator commands; still enforce in code.
- **Time zone, language, feature settings** become per-tenant columns rather than constants.
- **Web page.** A single-family site typically has one shared secret or no auth; multi-family needs the per-request tenant resolution of section 5 and tenant-scoped file URLs.
- **Shared quotas and cost.** One family's bulk upload can exhaust a shared LLM budget; per-tenant counters are cheap insurance.

### Gaps
- I found no authoritative write-up specifically titled or focused on "single-group bot to multi-group" migration pitfalls; the list above is inference from the framework docs and source code cited. Treat as a checklist to test, not as documented fact.
- Topics/forum-mode groups (`message_thread_id`) and Business/managed-bot modes were out of scope and not examined.
