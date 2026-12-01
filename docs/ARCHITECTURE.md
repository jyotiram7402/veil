# Architecture

Module-by-module map. Read this when a task touches more than one area. Setup is in
`docs/SETUP.md`, the security model in `docs/SECURITY.md`; the rules to follow when changing
the code are at the end of this file (Conventions, Things that bite).

## Request / data flow

There is no middleware: every page, layout and API route checks the session itself.

```
Browser ──► Server Components (src/app/**/page.tsx, layout.tsx)
              │  getSessionUser() (React-cached per request) + supabaseServer() → RLS as the user
              │  / /login /enter /i/<token> /d/<token>: signed in → /chats or /chat (redirectIfSignedIn)
              │  (app)/layout.tsx: signed out → /login; not an admin → /chat
              │  /chat: signed out → /enter; an admin → /chats; suspended or archived → /expired
              ▼
        Client Components ──► fetch /api/** for every mutation
              │                  └─ route handler: auth check → zod parse → supabaseServer (RLS)
              │                     or supabaseAdmin (service role, only after explicit checks)
              └─ supabaseBrowser() for Realtime (postgres_changes, broadcast, presence)
```

### Speed

Measured on the live site (2026-11-16, from India through `bom1` to the function in `sin1`):
a request that touches no database takes about 150 ms, every database call adds a round
trip of 20–60 ms, and a function that has been idle adds about 0.6 s once (a cold start).
So what a page or route costs is mostly how many calls it makes *one after another*.

- Calls that do not need each other's answer start together (`Promise.all`). A chat page is
  two steps deep (it was six), the member's page three (was six), the admin shell three.
- `getAuthUserId()` checks the session with Supabase Auth and stops there. Routes that only
  need to know who is asking use it (messages, read, heartbeat, vanish, upload, calls, the
  chat list). `getSessionUser()` adds the `profiles` row: for pages, and for anything that
  checks `is_admin`. Both are verified by Supabase on every request; nothing trusts the cookie.
- A read that row-level security already guards runs alongside the session check (the 5 s
  message poll is one step instead of three). A write waits for the session check.
- In the browser: the admin's log-in form checks its fields with `entry-checks.ts`
  (no validation library is shipped to them; the server still validates with zod), dates are
  formatted by `format.ts` without a library, the image viewer animates with CSS, and the
  image compressor is fetched only when a large photo is attached.

## Route groups (`src/app`)

| Path | Who | What |
|---|---|---|
| `page.tsx` | signed-out | first screen: animated moji wall, User login / Admin login (`components/auth/first-screen.tsx`); signed-in visitors are redirected by the page |
| `(auth)/login` | admin | Admin login: username + password (`/api/auth/login`, admins only), inside `components/auth/auth-shell.tsx` |
| `(auth)/enter` | member | User login: name + hashcode (`components/auth/member-login.tsx` → `/api/auth/member-login`), and "Forgot hashcode?" (`/api/auth/forgot`) |
| `(app)/layout.tsx` | admin | requires `is_admin`; loads chat list (`loadChatsForUser`) into `AppShell` |
| `(app)/chats`, `chats/[id]` | admin | chat list + thread (`components/chat/chat-thread.tsx`) |
| `(app)/admin`, `admin/[id]` | admin | Members: `admin/layout.tsx` → `components/members/members-shell.tsx` (list, data in `members-provider.tsx`) beside one person's screen (`member-screen.tsx`); "Add someone" (`add-someone-dialog.tsx`) |
| `(app)/rooms`, `rooms/[id]` | admin | rooms dashboard + room management (`components/rooms/*`) |
| `(app)/settings` | admin | own profile, sign-in, chat rules for everyone (`components/settings/settings-screen.tsx`) |
| `(user)/chat` | member | single 1:1 chat with an admin (`components/user-chat.tsx`) |
| `(user)/expired` | anyone | dead end for a link that has run out, is off, was used or is gone (`?why=ended\|off\|direct`) |
| `i/[token]` | member | a member's invite link: the first screen while the link is open, else `/expired` |
| `d/[token]` | member | a direct link: the member's hashcode, filled in from the link's `#` part (`components/auth/direct-sign-in.tsx` → `/api/d/[token]`) |
| `join`, `join/[code]` | guest | room access-code form (`components/rooms/join-form.tsx`) |
| `room/[id]` | guest | room chat view (`components/rooms/room-chat.tsx`) |
| `error.tsx` | — | error boundary; shows `Ref: <digest>` to match against Vercel logs |

## API routes (`src/app/api`)

- `auth/` — `login` (the admin's: username + password; anyone else is signed out again and
  told to use User login), `logout`, `member-login` (public; name + hashcode, only while that
  member's invite link is open), `forgot` (public; files a hashcode request for the admin and
  always answers the same).
- `admin/hashcode-requests` — the open requests (GET), `[id]` DELETE dismisses one.
- `admin/` — `users` (list; create — bootstrap-token path when `profiles` is empty),
  `users/[id]` (archive / `?hard=1` delete), `.../suspend`, `.../restore`, `.../invite`
  (a new link, keeping the hashcode unless a new one is given; on/off; change the hashcode;
  keep it open for 48 hours, 7 or 30 days, or always; remove), `.../direct-link` (POST: set the
  hashcode and make a direct link), `.../settings` (per-user overrides), `.../chat`
  (open admin↔member chat), `settings` (global `app_settings`), `me` (own username/password).
- `chats/` — list/create (admin), `[id]` (rename/delete), `[id]/messages` (page via
  `before=`, resync via `after=`; every answer also carries `readers`, each member's
  `last_read_at`; a sent message is announced to closed apps after the answer has gone
  out), `[id]/read` (I have seen this chat up to now), `[id]/members`, `[id]/vanish`
  (disappearing messages: "I am leaving, and had read up to this time"), `[id]/mute` (PATCH
  `{ muted }` on the caller's own membership, written with the service role; 503 "Muting isn't
  available yet" until `v14.sql` has run).
- `messages/[id]` — delete. `upload` — avatars (public) / attachments (signed URLs).
- `d/[token]` — direct link + hashcode → rotate the member's auth password → sign in. The link
  is claimed before the sign-in, so it works once; a failed sign-in gives it back.
- `lock` — unlock `SessionLock` with the hashcode.
- `rooms/` — list/create, `[id]` (detail / patch status+flags), `[id]/invites`,
  `[id]/invites/[inviteId]` (revoke), `[id]/participants/[userId]` (perms/block/remove),
  `join` (public; access code → guest session).
- `calls/authorize?chatId=&feature=voice|video` — server-side call authorization.
- `calls/ice?chatId=` — the relay servers for a call in that chat: short-lived Cloudflare
  credentials, only for somebody who may be in the chat. The admin may ask without a chat
  (the relay check). `relay: false` is a normal answer: the call is then tried without one.
- `calls/[id]/ring` — the caller says a call has started ringing; the other person's closed
  app is told ("Incoming voice call"). Checks that the caller is in that 1:1 chat.
- `calls/[id]/event` — caller posts one call-outcome system message (idempotent); a missed
  or cancelled call is announced to the other person's closed app.
- `push/key` (the server's public key for notifications), `push/subscriptions` (POST: this
  device wants notifications; DELETE: it no longer does), `push/test` (POST: send one test
  notification to this device now).
- `profile`, `profile/heartbeat` (last_seen, and "the app is in front on this device" /
  "away" for notifications; answers 403 to a suspended or archived person, read from the same
  update, so it costs no extra query), `users/search` (admin picker), `health`.

## Libraries (`src/lib`)

- `env.ts` — typed env access; throws if public Supabase vars missing. Direct `process.env`
  reads elsewhere: `next.config.ts`, `webrtc/ice.ts`, `app/api/health`.
- `supabase/client.ts` (browser), `server.ts` (cookies, RLS), `admin.ts` (service role).
- `auth/session.ts` (`getAuthUserId`, `getSessionUser`, `requireSessionUser`,
  `redirectIfSignedIn`), `auth/username.ts` (`<username>@INTERNAL_EMAIL_DOMAIN`).
- `entry-checks.ts` (field checks for the admin's log-in form), `format.ts` (times and
  dates as the chat shows them).
- `api.ts` — `jsonError`, `serverError`, `parseBody(req, zodSchema)`, in-memory `rateLimit`,
  `clientKey`. `shared-rate-limit.ts` (server only) — `sharedRateLimit`, the limit every
  server instance shares; `token-bucket.ts` — the counting both use. `db-errors.ts` — `errorCode`, `isTaken` (a taken username, from Postgres or
  Supabase Auth) and `describeError` (the one log line).
- `validations.ts` — all zod schemas (login, users, messages, rooms, invites, join, display name).
- `queries.ts` — chat list + message paging queries.
- `rooms.ts` — access codes (`selector.verifier`, PBKDF2-hashed verifier), `validateInvite`,
  `assertRoomAdmin`, `recordAudit`. `permissions.ts` — effective chat/voice/video model.
- `settings.ts` — `app_settings` defaults merged with `profiles.settings` overrides.
- `vanish.ts` (server only: is this a disappearing chat, delete what was read),
  `read-cutoff.ts` and `attachment-path.ts` (its two pure rules: the cutoff time, and the
  storage path inside a signed link).
- `member-access.ts` (server only): finding a member by name (their username, or their display
  name when nobody else has it; never an admin or a room guest), checking a hashcode against
  their invite link and its open window, direct links, and hashcode requests.
  `invite-window.ts` (pure, shared with the screens): how long links stay open and how that
  reads. `device-label.ts`: "Android · Chrome" from a user agent. `auth/sign-in-member.ts`:
  set a member's auth password to a new random one and sign the browser in. `db-errors.ts` also
  tells a table or column that a migration has not made yet (`isNotSetUp`).
- `password.ts` (PBKDF2), `invite-token.ts`, `url.ts` (app origin for links), `clipboard.ts`
  (`copyText`: copy buttons copy, they never open the share sheet), `utils.ts` (`cn`, `apiErrorMessage`, `normalizeUsernameInput`),
  `moji.ts` (emoji avatars: the catalog and the stable pick per user id).
- `turn.ts` (server only: trades the Cloudflare TURN key for short-lived relay credentials).
- `lockout.ts` (server only): `lockOut` (random password, Supabase Auth ban, forget the
  person's notification devices) for Suspend and Remove; `letBackIn` (lift the ban) for
  Unsuspend and Restore.
- Notifications: `web-push.ts` (server only: encrypts one push and signs it, on Node's
  `crypto`; also the list of push services an address may belong to), `push.ts` (server
  only: the server's key pair, a person's devices, who is told about a message or a missed
  call), `push-client.ts` (the browser's half: permission, service worker, subscription;
  imports nothing, so it runs in a plain Node test).
- `webrtc/` — `ice.ts` (the servers a call uses: the relay from `/api/calls/ice`, else public
  STUN; no candidate pool, see Things that bite), `relay-check.ts` (the admin's relay test),
  `signaling.ts` (private broadcast channel; a message sent while it is joining waits),
  `codec.ts` (audio/video constraints, Opus preference), `stats.ts` (quality from getStats),
  `video-governor.ts` (how large a picture to send), `audio-level.ts`,
  `errors.ts` (error codes → friendly text), `microphone.ts` (opening the microphone, with
  one more try), `mic-help.ts` (what to do about a refused microphone on this device, and the
  "tap Allow" hint), `ringtone.ts` (ring + buzz),
  `devices.ts` (which cameras / sound outputs can be switched), `types.ts`.

## Client state & hooks

- Zustand stores (`src/store`): `session-store` (current profile; `locked` while the screen
  lock covers the chat), `chat-store` (chats, messages by chat, optimistic `local-` ids;
  `readAt`: how far each member has read, only ever moving forward (`noteReads`); for
  disappearing messages `dropReadMessages`, `leftBehind`, `matchServer`), `presence-store`
  (online set, typing), `sync-store`, `call-store` (call + media state), `push-store`
  (notifications on this device: status, the help sheet, whether the pill was dismissed).
- `use-chat-realtime` — channel `chat:<chatId>`: message INSERT/DELETE, `chat_members`
  UPDATE (someone read the chat: the ticks), typing broadcast, and the server's `vanished`
  broadcast.
- `use-chat-list-realtime` — channel `chats:<userId>`: previews, unread, new memberships; a
  deleted message makes it load the list again. Joined once, not again on every message.
- `use-presence` — channel `presence:<32 hex>` (online dots only; never used for auth). The
  server makes the name from the service-role key (`lib/presence-topic.ts`, HMAC-SHA-256 of a
  fixed label) and the admin, member and room pages hand it down, so the public code and the
  anon key don't reveal it. Changing the service-role key moves everyone to a new name.
- `use-resume-sync` — 5 s poll while visible + immediate resync on focus/visibility/online.
  An empty chat asks for the newest page; `exact` mode (disappearing chats) also takes off
  the screen what the server no longer has.
- `use-vanish-on-leave` — disappearing messages, the screen's half (see below).
- `use-mark-read` — tells the server "I have seen this chat" (`[id]/read`), only while the
  chat is on screen: the page visible and the screen lock not covering it. It sends when a
  message from someone else is newer than the last one it reported, at most every 1.5 s,
  and again on coming back. Used by the admin's chat screen and the member's.
- `use-heartbeat` — every 30 s while the app is in front: `last_seen_at`, and for a device
  with notifications on, "do not notify this device". Says "away" when the app is left.
  Runs for the admin and for members. On a 403 it turns notifications off on that device,
  signs out and goes to `/expired`: that is how a suspended member's open app ends.
- `use-call` — the WebRTC engine (see below). `use-media-devices` — the device list for the
  call screen.

## Rate limits

- Two kinds. `sharedRateLimit(key, limit, perMs)` (`lib/shared-rate-limit.ts`) guards what can
  be guessed: Admin login (10 a minute per address), a member's name and hashcode (10 a minute
  per address, 6 per 5 minutes per name), a direct link's hashcode (8 a minute per link and
  address), the screen lock (8 a minute per person and address), room access codes (10 a
  minute per address) and the first-admin token. `rateLimit` (`lib/api.ts`) only stops floods
  (message send, call ring, push devices, hashcode requests, room and invite creation, the
  disappearing-messages route, relay credentials).
- The shared one is a token bucket in Postgres (`v15.sql`, `take_rate_token`): every server
  instance takes from the same row, under a row lock, so a cold start hands out nothing new.
  The key is SHA-256-hashed in the server first: the table never holds an address, a
  name or a token. Rows idle for a day go now and then (1 call in 100).
- One database call (20–60 ms) per guarded attempt. Flood guards stay in memory so that
  sending a message waits for nothing extra.
- When the database cannot answer (before `v15.sql` has run, or an outage), the route falls
  back to an in-memory bucket and logs `[rate-limit] shared limit unavailable…` once per
  instance. Attempts are never let through unlimited.
- The address is the first entry of `x-forwarded-for`. Vercel overwrites that header with
  the client's address (its docs: "to prevent IP spoofing"), so on Vercel it cannot be
  chosen by the client.

## Database (`supabase/*.sql`, mirrored by hand in `src/types/database.ts`)

- Tables: `profiles` (1:1 `auth.users`; `is_admin`, `suspended`, `archived`, `is_room_guest`,
  `settings`), `chats` (`direct|group|room`; rooms add `status`, `expires_at`,
  `max_participants`, `chat/voice/video_enabled`), `chat_members` (`role`, `blocked`,
  `removed_at`, `can_chat/voice/video`, `last_read_at`), `messages` (`text|image|file|system`),
  `invite_tokens`, `app_settings`, `room_invites`, `room_audit_log`, `call_sessions`,
  `signup_codes` (v10; no longer used: sign-up codes were removed on 2026-11-27, the table is
  left as it was), `push_subscriptions`
  (v12; one row per device that wants notifications) and `push_keys` (v12; the server's
  one key pair), both service role only. v16 adds `invite_tokens.expires_at`, `direct_links`
  and `hashcode_requests` (service role only).
- SECURITY DEFINER helpers used by RLS: `is_chat_member`, `is_chat_admin`, `is_admin`,
  `is_room_admin`, `can_access_chat`, `can_chat_in`, `shares_chat`; RPCs
  `claim_room_seat` (advisory-locked seat claim), `get_or_create_admin_user_chat`,
  `get_or_create_direct_chat` (admin-only since v9).
- Column grants say what a signed-in person may write: `chat_members.last_read_at` (v5); on
  their own profile `display_name`, `bio`, `avatar_url`, `last_seen_at`; on their calls the
  state columns; nothing on messages except inserting text / image / file (v11). A new
  column that the browser's own session must write needs a grant in its migration.
- Storage buckets: `avatars` (public), `attachments` (private, per-chat path, signed URLs).

## Auth flows

- **Admin:** Admin login (`/login`) → `/api/auth/login` → `signInWithPassword(<username>@domain)`,
  then `is_admin` is checked; anyone else is signed out again (this session only).
- **Member:** the admin adds them in Members → Add someone (username, name, hashcode) and sends
  the invite link `/i/<token>`. It shows the first screen while it is open; User login (`/enter`)
  takes the name and hashcode → `/api/auth/member-login` finds the member, checks the hashcode
  against their invite link, refuses if the link is off or past `expires_at`, sets the auth
  password to a new random value and signs the browser in → `/chat`. The same works from `/`
  for as long as the link is open. A new link is open for 48 hours; the admin keeps it open
  longer from the person's screen.
- **Forgot hashcode:** `/enter` → "Forgot hashcode?" → name → `/api/auth/forgot` files one open
  request for that member and notifies the admins. The admin checks it is really them, then
  Send a direct link: `/api/admin/users/[id]/direct-link` sets the hashcode they typed and
  returns `/d/<token>#<hashcode>`. The member opens it, sees the hashcode filled in, taps
  Start → `/api/d/[token]` → `/chat`. Works once, for 48 hours, even while the invite link is
  off or has run out.
- `SessionLock` (setting `screen_guard`) re-locks on tab hide; unlock with the hashcode via
  `/api/lock`. A member who joined with a sign-up code before codes were removed still
  unlocks with their own password (`/api/lock` falls back to it).
- **Room guest:** admin creates room + invitation → `/join/<code>` → `/api/rooms/join`
  creates an ephemeral `is_room_guest` user, claims a seat, consumes one invite use →
  `/room/<id>`.
- **Suspend / Remove:** the flag on `profiles`, then `lockOut` (see `lockout.ts`). Remove also
  revokes their invite links, so a restored member needs a new one; a suspended member's link
  works again once they are unsuspended. With `v13.sql`, `can_access_chat()` and
  `is_chat_member()` are false for a suspended or archived person, so the database itself
  shuts them out of every chat, attachment and call channel.

## Calling

- Only 1:1 direct chats. One `CallProvider` serves the whole app: `app-shell.tsx` mounts it
  for the admin with every direct chat from the chat list, `user-chat.tsx` for a member with
  their one chat. The engine joins the `call:` channel of each of those chats, so a call rings
  on any screen and keeps running across navigation; it runs one call at a time and answers
  `busy` on the other channels (the caller then logs a missed call). Header buttons start a
  call with `useCallActions().startVoice(chatId)`. Room-view call icons are placeholders.
- Signaling: private Supabase broadcast channel `call:<chatId>`; `realtime.messages` RLS
  (v7) limits it to chat members. Events: `call_started` (+offer, +`media`: the caller's
  camera on means a video call), `call_ring` and `call_ringing` (below), `call_accepted`,
  `call_rejected`, `call_cancelled`, `answer`, `ice_candidate`, `offer` (ICE restart),
  `call_ended`, `busy`, `media_state` (microphone and camera on/off; the only source for
  "their camera is on"). Messages carry `callId`; stale ones are ignored. Who is calling is
  shown from the chat's own member data, not the message. `signaling.ts` listens only to the
  events in its list: a new event has to be added there, and an older open tab never hears
  one it does not know.
- Ringing a device that was not listening (`use-call.ts`). A broadcast reaches only the
  devices that are on the channel at that moment, so a phone whose app was closed, or whose
  connection slept in the background, missed `call_started`. While the call rings, the
  caller therefore repeats it every 2 s as `call_ring`, with the offer as it is by then
  (`pc.localDescription`, which already holds the network addresses gathered so far: the
  late device also missed those). A device that starts ringing answers `call_ringing`; the
  caller then shows "Ringing…" instead of "Calling…" and keeps ringing for at least 25 s
  more (90 s at most). Without that, a call rings for 45 s. It is a new event and not a
  second `call_started` on purpose: the code before this change answers a second
  `call_started` with `busy`.
- A ringing device that hears no repeat for 8 s while it is visible stops ringing ("Missed
  call"): the caller's app is gone. A later repeat makes it ring again. This only starts once
  a `call_ring` has been heard, so a caller on an older version is never cut short.
- The last 20 calls that ended on a device are remembered, so a repeat that was already on
  its way cannot make a declined call ring again.
- One person on two devices (the admin's laptop and phone): both are on the channel and
  hear everything. A `call_started` they sent themselves is ignored (before, the other
  device rang for its own outgoing call). When one device answers, declines or is busy,
  the other stops ringing; anything else a device hears from its own person is ignored
  (before, the device that had not answered ended the call 30 s later).
- One `RTCPeerConnection` per call. The caller offers a video line with every call, so camera
  on/off is `replaceTrack` (no renegotiation). The side that answers takes over that same
  line after reading the offer (`adoptOfferedVideo`); a transceiver it added itself would
  never be negotiated and its camera would not be sent. Caller-only ICE restart with backoff.
- Microphone (`openMicrophone` in `webrtc/microphone.ts`): the first try asks for the
  cleaned-up voice (echo cancellation and the rest, `codec.ts`). If the browser answers
  `NotReadableError`, `AbortError` or `OverconstrainedError` it waits 400 ms and asks once
  more for a plain `{ audio: true }`. Android Chrome gives `NotReadableError` when another app
  still holds the microphone (a phone call, a voice note, another tab) and sometimes for a
  moment right after the permission was granted; a chosen microphone that was unplugged gives
  `OverconstrainedError`. A refusal (`NotAllowedError`) is never asked twice.
- When a call cannot start or be answered, `classifyMediaError` (`errors.ts`) picks the
  message. Only the browser's microphone errors say "microphone"; anything else (a bug, a
  failed offer) is `SETUP_FAILED`, "The call couldn't be set up". Until 2026-11-26 every
  unknown error said "The microphone could not be started", which sent people to their
  microphone settings for a fault that was not there. The error's name (never its message)
  goes on screen in brackets, and the whole error to the console as
  `[call] the call could not start` (or `be answered`). Both are tested with a pretend
  browser in `tests/microphone.test.mjs`; the rest of calling is not.
- A refused microphone (`NotAllowedError` or `SecurityError`) is split by who refused.
  Inside another app's built-in browser (its user agent names Instagram, Facebook, LinkedIn,
  Snapchat, WeChat, TikTok or Line, or says `; wv)` for an Android WebView) it is
  `MIC_IN_APP_BROWSER`, which sends people to Chrome or Safari. A browser without WebRTC
  there gets the same message instead of "This browser doesn't support voice calls". Chrome's
  "Permission denied by system" (the device has not let the browser use the microphone) is
  `MIC_BLOCKED_BY_SYSTEM`; "Permission dismissed" (the question was closed) is
  `MIC_PROMPT_DISMISSED`; anything else is the site's own setting, `MIC_PERMISSION_DENIED`.
  `micHelp` (`webrtc/mic-help.ts`) then picks the steps for this device and browser, from the
  user agent, `onApplePhone` (an iPad says it is a Mac) and `onHomeScreen` (an installed app
  has no address bar, so it gets the browser's settings instead). The call screen shows them
  under the message (`errorHelp` in the call store). Until 2026-12-01 every refusal said
  "Allow it for this site in your browser", which is no help when the device blocks the
  browser itself, and people could not find that setting. The steps follow each browser's
  menus as of late 2026; when a browser moves them, `mic-help.ts` is the one place to change.
  Tested in `tests/mic-help.test.mjs`.
- While the browser is about to ask for the microphone (`permissions.query` says `prompt`),
  the call screen says "Tap Allow when your browser asks to use the microphone." (`askingMic`),
  so the question is not closed or refused by mistake. A browser that can't answer the query
  shows nothing extra.
- Camera (`startCamera` / `switchCamera` in `use-call.ts`): a phone can have one camera open
  at a time, so the one in use is let go before another is opened, and comes back if the other
  does not start. "Flip" asks a phone for the other *side* (front / back) and lets the browser
  pick the lens; stepping through device ids lands on the wide or the zoom lens. A computer's
  cameras do not report a side: there Flip takes the next device. Camera changes run one at a
  time, and a camera that opens after it was switched off (or after the call ended) is let go.
- Picture quality: the video sender is told to hold the resolution (`keepResolution` in
  `codec.ts`, `degradationPreference: "maintain-resolution"`). Left alone, Chromium began a
  call at 180×320 and was still at 360×640 a quarter of a minute later, on a perfect
  connection; told to hold, it sends 720p from the first second and pays in frames per second
  when it must. `video-governor.ts` is the safety valve: fed by the 3 s stats sample, it
  steps the sent size down (`scaleResolutionDownBy` 1 → 1.5 → 2 → 3) when the frame rate
  has collapsed, and back up after a good stretch. The same sample fills "call details".
- UI: `components/call/call-screen.tsx` (+ `call-stage`, `call-controls`, `call.module.css`)
  only reads `call-store` and calls the actions `use-call` returns. A closing state
  (`isCallOver`) keeps the screen up for 2.5 s; an error stays until closed (`dismiss`).
  "Chat" shrinks the call and, for the admin, opens that chat (`onOpenChat`). Shrunk, a video
  call is `call-float.tsx` (a floating window with both pictures) and everything else the
  pill; while the lock is up it is always the pill. The window's corner lives in
  `CallScreen` state, so it stays where it was put for the rest of the call. Its `<video>`
  elements play the same `MediaStream`s as the stage (sound stays on the provider's
  `<audio>`).
- Dragging the window: a drag starts after 6 px, and only then does the window take pointer
  capture (capturing on press would send the release, and so the click, to the window
  instead of its buttons). The corner is chosen from where the pointer let go, not from the
  window's position on screen, which React may not have drawn yet. The move to the corner is
  a FLIP in a layout effect. A click that arrives within 350 ms of a drag ending is that
  drag's release and is dropped; after a long touch drag the browser sends no click at all,
  so a flag that waited for one would eat the next real tap.
- The call screen and the pill sit above a member's screen lock (z-index 90, the lock is 80):
  a call can be answered, seen and ended without unlocking, while the chat stays behind the
  lock. While locked the pill moves to the top, where the chat header would be. The lock
  does not take the keyboard focus while the full call screen is up.
- A closed app learns of a call through a notification (see Notifications): the caller
  POSTs `/api/calls/[id]/ring` when the call starts, and the repeats above reach the app once
  it is open. The admin holds one Realtime channel per person; Supabase caps channels per
  connection (100 by default, unverified).
- `/api/calls/authorize` runs at start, accept, every reconnect and every 30 s.
- Outcome → caller POSTs `/api/calls/[id]/event` → one `system` message in the chat. A
  declined call is stored with the status `rejected`: the table has no `declined`, and until
  2026-11-17 that update failed, so a declined call left no note in the chat.
- The relay (TURN, Cloudflare Realtime). Two devices on different networks usually cannot
  reach each other directly, so the call passes through a relay. The owner's Cloudflare key
  (`CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN`) stays on the server; `turn.ts`
  trades it for credentials that work for 12 hours (longer than any call: a relay drops a
  call whose credentials run out), and `/api/calls/ice` hands those to a signed-in member
  of the chat. Of Cloudflare's addresses three are passed on: UDP 3478, TCP 80 and TLS 443
  (more only make the browser open more connections; port 53 is blocked by browsers).
  The browser asks for them together with the permission check when a call starts, and
  already while the phone rings on the side that answers, so the relay adds no waiting. An
  answer with a relay is reused for 10 minutes; an answer without one is asked again. The
  browser never waits longer than 4 seconds: without an answer the call uses public STUN
  only, which is enough on one network. Not set up yet in production, so not yet seen
  working with real credentials (unverified).
- A call that has not connected 30 seconds after it was answered ends on both sides with
  "Couldn't connect the call…" (`expectConnection`). Before, it said "Connecting…" for
  ever. A call that never connected keeps saying "Connecting…" while it retries;
  "Reconnecting…" is for a call that was connected.
- Media is end-to-end between the two browsers, direct or through the relay (the relay only
  passes encrypted packets on); nothing is recorded or stored. "Call details" (tap the
  timer) ends with "direct" or "via relay".

## Read ticks

- A message of mine is read when every other member's `chat_members.last_read_at` is at or
  after its `created_at` (`message-list.tsx`, compared in milliseconds). Unknown counts as
  not read.
- The other side's read time arrives three ways: with the page (both chat pages pass
  `readers`), live through the `chat_members` UPDATE the read causes (RLS: only members of
  the chat receive it, so it cannot be faked by someone outside), and with every resync poll
  (`readers` in the messages answer), which covers a sleeping live connection within 5 s.
- Only `use-mark-read` marks a member's chat as read, and only while it is on screen and
  unlocked: the member's chat page no longer marks it read on the server while it renders,
  which counted messages as read behind the screen lock. The admin's chat page still does
  (the admin has no lock), and the old client-side marking, which also ran in a tab in the
  background, was replaced by the hook.
- Groups: read when everyone else has read it. In disappearing chats a message turns blue and
  then goes when its reader leaves.

## Disappearing messages

- The rule: a message is deleted for both people once the person it was sent to has read it
  and then leaves the chat. An unread message stays. Deleted means the row is gone from
  `messages` and its file from the `attachments` bucket: no soft delete, no undo.
- The switch is the setting `disappearing_messages` (`settings.ts`), off by default: for
  everyone in `app_settings`, or per person in `profiles.settings`. Only the admin routes
  write either; no migration was needed. For a chat, the member's value counts
  (`chatIsDisappearing`); 1:1 chats only. A screen learns the setting when its page loads, so
  a change reaches an open chat the next time it is opened. The server checks every request.
- "Read" is decided on the screen (`use-vanish-on-leave.ts`): the chat is mounted, the page
  is visible, and the screen lock is not covering it. The hook keeps the time of the newest
  message received in that state. "Leaving" is the chat screen unmounting, or the page being
  hidden (`visibilitychange`) or unloaded (`pagehide`).
- On leaving, the screen drops those messages from the store at once and remembers the
  cutoff (`dropReadMessages(…, remember)` → `leftBehind`), then tells the server:
  `POST /api/chats/[id]/vanish { upTo }`, by `sendBeacon` when the page is going, else `fetch`.
- The server (`vanish.ts`): session → `can_access_chat` → setting on → delete the rows with
  this `chat_id`, a `sender_id` that is not the caller (or none: call notes) and
  `created_at <= cutoff`. Rounds of 300, files first, at most 3000 per request (the answer
  says `more` and the screen asks again). Then one broadcast `vanished { reader, upTo }` on
  `chat:<chatId>` through Realtime's HTTP endpoint; open chats drop the same messages.
  So a caller can only ever delete what was sent *to them*, in a chat they are in.
- Each of these was a bug found while testing:
  - The cutoff runs to the end of its millisecond (`read-cutoff.ts`). Postgres counts in
    microseconds, JavaScript in milliseconds: cut down, the newest message, the one the time
    was taken from, lay just past the cutoff and was never deleted.
  - The lock says it is closed in a layout effect, and at once when it closes again
    (`session-lock.tsx` → `session-store.locked`); the hook takes its first look a tick
    later. Otherwise messages behind the lock counted as read whenever the hook's effect ran
    before the lock's.
  - A closed chat screen is believed a tick later, and not at all if the same chat is back by
    then. React's development mode opens every screen twice; that deleted messages on opening.
  - `leftBehind` stops an answer that was already on its way (the 5 s poll, a page from the
    router) from putting the messages back during the moment the server needs.
  - A leave the server has not confirmed is told again: when the chat is next on screen, when
    the page is hidden again, and when the browser reports `online`. A beacon has no answer,
    so a leave sent by beacon is confirmed once on return.
  - `use-resume-sync` runs in `exact` mode in these chats: every round fetches the newest
    page and `matchServer` takes off the screen what the server no longer has. Without it, a
    sender whose page was in the background while the other person read and left kept seeing
    their own deleted messages. It is also what makes the feature work where the live
    connection is blocked.
- Known simplifications: a chat that is scrolled up, or covered by the call screen, still
  counts as on screen. `matchServer` judges only the newest page (40 messages). Not yet seen
  on the live site: the broadcast request and the change feed's DELETE events (both only make
  it faster; the 5 s check covers for them).

## Notifications

- What: a notification for a new message, for an incoming call and for a missed call, on a
  device where the app is closed or in the background. It is web push: the browser's own push service (Google,
  Apple, Mozilla, Microsoft) carries it to `public/sw.js`, which shows it. There is no
  account with any of them and no package: the two standards are written out in
  `src/lib/web-push.ts` (RFC 8291 for the encryption, RFC 8292 for the sender's proof).
- Turning it on is per device: the pill on the chat home and in the member's chat, or the
  item in the menu (`components/notifications.tsx`). `push-client.ts` asks for the
  browser's permission inside the tap itself (Safari insists), registers `/sw.js`, fetches
  the server's public key, subscribes, and hands the subscription to
  `POST /api/push/subscriptions`. A device that is on repeats that last step at every page
  load, which also gives the device to whoever is signed in now. Signing out removes it.
- The server's key pair is one row in `push_keys`. The server makes it the first time it is
  needed, so there is no environment variable to set. A device that subscribed under another
  key renews itself at its next page load.
- Sending (`src/lib/push.ts`) happens after the answer has gone out (`after()`):
  `chats/[id]/messages` POST → `notifyNewMessage`, `calls/[id]/ring` → `notifyIncomingCall`,
  and `calls/[id]/event` with `missed` or `cancelled` → `notifyMissedCall`. Told are the other people of the chat who are not
  suspended, archived, blocked or removed. Rooms send nothing, and a member is only ever
  told about the admin's messages. Someone who muted the chat (`chat_members.muted`, v14) is
  not told about its messages; calls ignore mute and still ring.
- A hashcode request (`auth/forgot`) tells the admins (`notifyHashcodeRequest`): "Hashcode
  request", "<name> asked for their hashcode.", opening that person in Members. Only a name
  that belongs to a member who can sign in makes one.
- `notifyNewMessage` and the chat list (`loadChatsForUser`) read `chat_members` with `*`,
  not by naming `muted`: before `v14.sql` has run the column is missing, and naming it would
  break the chat list and every message notification.
- What it says: never the message. The admin reads the sender's name and "New message" (or
  "Incoming voice call", "Missed voice call"). A member reads only "New message" or
  "Incoming voice call": a member's lock screen does not show who they talk to. One
  notification per chat (`tag`); the next one replaces it.
- An incoming call: `ring: true` makes the service worker keep it on screen until it is
  dealt with (`requireInteraction`, computers and Android). It is only worth 45 s (`TTL`),
  and it shares its topic with the missed-call notice of the same chat, so a phone that was
  offline during the ring gets "Missed voice call" instead. A call answered on another device
  leaves its notification until the app is next opened on that phone (opening it clears
  them all).
- A device with the app open and in front gets none. `use-heartbeat` tells the server every
  30 s while the app is in front, with the device's push address; the server keeps the time
  in `push_subscriptions.seen_at` and skips a device seen in the last 45 s. Leaving sends
  "away", which clears the time at once. "In front" means visible, and on a computer also
  focused: a window open behind another one is not being read. The rule is per device, so
  a laptop left open does not silence the phone.
- A push service answers 404 or 410 for a device that is gone, and its row is deleted. A
  person keeps at most ten devices.
- iPhone and iPad deliver only to an app on the Home Screen (iOS 16.4 or later). In Safari
  the pill says "Get notifications" and shows the steps. On those devices every push must
  show a notification or the permission is withdrawn: that is why the service worker always
  shows one, and why the choice to stay quiet is made on the server.
- "Send a test notification" (in the menu while notifications are on) posts this device's
  push address to `/api/push/test`; `sendTestPush` sends it a fixed notification at once,
  even while the app is open on it, and the toast says what the push service answered:
  `sent`, `failed`, `not-registered` (the address is not one of this person's devices, or
  the push service said it is gone, and the row is deleted) or `not-set-up`. It is the quick
  way to tell a phone that does not show notifications from a server that does not send them.
- Before `supabase/v12.sql` has been run both routes answer 503, the screen says
  notifications are not available yet, and sending is skipped without an error.
- Not built: muting one chat, and answering straight from the notification (it opens the
  app, which then shows the call).
- Tested against the standard's own example values, and with pretend browsers and push
  services. Not yet seen: a real delivery to a real phone.

## Tests

- `tests/*.test.mjs`, run by `npm test` and by GitHub after every push
  (`.github/workflows/tests.yml`, Node 24). Node's own test runner loads the files in
  `src/lib` as they are (Node strips the types), so nothing is installed and nothing is
  built; a run takes a few seconds.
- `tests/hooks.mjs` points `@/...` at `src/` and swaps three modules for stand-ins in
  `tests/fakes/`: `server-only` (empty), `@/lib/env` (made-up values; a test changes them
  through `globalThis.__env`) and `@/lib/supabase/admin` (an in-memory database that knows
  the queries `vanish.ts` and `push.ts` make, compares times in microseconds as Postgres
  does, and writes each query it gets into `globalThis.__db.calls`).
- A file under test can import other files in `src/` through `@/...` and Node's own
  modules, nothing else: there is no `node_modules` in the run, so React, Next and every npm
  package are out of reach. Node only strips types, so `enum` and `namespace` cannot be used
  there either. Logic worth testing goes into a module like that, as `read-cutoff.ts` and
  `attachment-path.ts` are.
- Covered: disappearing messages (`vanish.ts`, `read-cutoff.ts`), notifications
  (`web-push.ts` against the standards' own example values, `push.ts`, `push-client.ts`,
  `public/sw.js`), `attachment-path.ts`, `turn.ts`, `db-errors.ts`, `token-bucket.ts` and
  `shared-rate-limit.ts`. Not covered: API routes, screens,
  calls, the database policies.
- Nothing in the repository makes Vercel wait for the tests: a red cross on GitHub does not
  stop a deployment.
- Also covered: invite links, hashcodes, direct links and hashcode requests
  (`member-access.ts` against the in-memory database, `invite-window.ts`, `device-label.ts`).

## Members and Settings

- `(app)/admin/layout.tsx` renders `MembersShell`, so the list stays mounted while people are
  opened beside it (`admin/[id]`). `MembersProvider` loads everyone (archived included) and the
  open hashcode requests once, and the requests again whenever the app comes back to the front;
  the list and the person's screen read the same data, so a change shows on
  both at once. A failed reload keeps the list on screen and says so in a toast.
- Phones and tablets show one screen at a time. From 1280px (`xl`) the list stays beside the
  person: the 380px chat column still leaves room there. `ScreenHeader`'s back button hides from
  the width where the screen it goes back to is already showing (`hideFrom`).
- Hashcode requests head the list, each with an Answer pill that opens the person. There,
  "Send a direct link" answers it (the request is cleared by the server and in the list);
  Dismiss drops it without a link.
- Hashcodes are typed in plain view, not as passwords: the admin has to read them back to the
  member. The server never returns one; a direct link carries it after `#`.
- Chat rule labels and fallbacks are in `components/settings/chat-rules.ts`. The fallbacks repeat
  `DEFAULT_SETTINGS` because `lib/settings.ts` is server-only.
- Switching disappearing messages on asks first, and so does going back to everyone's setting
  when that switches them on for this person.
- A failed save puts back only the keys it changed, so it never undoes a later change that worked.
- The longest-message field is uncontrolled and keyed by the saved value plus a counter, so a
  value the app held to its limits (100–20,000) shows as it was saved.
- "Are you sure" is `useConfirm()` (`ui/confirm-dialog.tsx`), never `window.confirm()`; focus
  starts on Cancel. Dialogs have `outline-none` because Radix focuses the dialog itself when the
  focused control inside it unmounts (a step of "Add someone" changing).
- A row's form closing gives focus back to the row. The account buttons are not disabled while a
  request runs (a disabled, focused button drops keyboard focus); a ref stops a double action.
- Settings → Calls → Call relay runs `checkRelay()` (`lib/webrtc/relay-check.ts`).

## Conventions

- Never trust a role or an id sent by the browser. Every route checks the session again;
  admin means `profiles.is_admin`; room actions also call `assertRoomAdmin()`.
  `supabaseAdmin()` (service role) only after those checks, and only on the server.
- Server-only modules start with `import "server-only"` (`rooms`, `permissions`, `queries`,
  `settings`, `invite-token`, `member-access`, `vanish`, `turn`, `push`, `web-push`).
- Environment variables are read through `src/lib/env.ts`. The exceptions: `next.config.ts`
  (the Supabase host) and `src/app/api/health` (booleans only).
- A new route: copy `src/app/api/rooms/route.ts`. Session check → 401, `is_admin` → 403,
  `parseBody(req, schema)` with a schema from `src/lib/validations.ts`, the query, then
  `NextResponse.json` or `jsonError`. No route sends a database's own error text to the
  browser: a failure goes through `serverError(area, error, message)`, which logs
  `[area] code status text` (never the request, the body or the row values in `details`) and
  answers 500 with the plain sentence. Where the database's answer means something the person
  can act on (a username already taken, the same password again), say that instead, with its
  own status. Screens show `apiErrorMessage(body, fallback)`.
- Every change goes through `fetch` → an API route. Realtime is only listened to
  (postgres_changes, broadcast, presence).
- A message that is being sent has a `local-` id until the server's row replaces it.
- Usernames match `^[a-z0-9_]{3,24}$`; the auth email is `<username>@INTERNAL_EMAIL_DOMAIN`.
- A schema change is a new idempotent `supabase/vNN.sql` (never edit one that has run in
  production), listed in `supabase/README.md`, mirrored in `src/types/database.ts`, and run
  in the production SQL editor before the code that needs it is deployed.
- Phones first: `h-screen-mobile`, `env(safe-area-inset-*)`, 16px inputs on phones (iOS zooms
  into anything smaller), 40px icon buttons. The look is in `DESIGN.md`.
- Styling: never set one property from both a CSS module class and a Tailwind utility; which
  one wins depends on the order the stylesheets load.
- Library versions in `package.json` are exact (no `^` or `~`). To update one, raise its
  number on a branch, check that the Vercel previews build and the GitHub tests pass, then
  merge. Look for new versions now and then, Next.js and supabase-js first: their releases
  carry security fixes, and nothing brings them in by itself.
- The code carries no comments. The reasons for the way something is built are written down
  in this file, next to the part they belong to.

## Things that bite

- There is no `middleware.ts` (deleted 2026-11-18). The one in the repo root never ran: with
  `src/app`, Next.js only loads `src/middleware.ts`. Adding one would put two calls to
  Supabase (`getUser` and the profile) in front of every request, `/sw.js` and `/api/health`
  included, so measure before doing it. Sessions are refreshed by the browser's Supabase
  client and by API routes; Server Components cannot write cookies, so `supabaseServer()`
  skips that write there.

- Builds run the type check (since 2026-11-17); the linter still does not run during builds
  (`next.config.ts`). A type mistake fails the Vercel build, and the previous deployment stays
  live.
- Every library in `package.json` has an exact version (since 2026-11-18, the versions the
  builds of that day installed), so every build installs the same ones. There is no lockfile,
  though: the libraries those bring in still follow their own ranges, so a new release of one
  of them can still change a build. Security fixes in libraries arrive only when someone
  raises a version number (see Conventions).
- The two clients made with `@supabase/ssr` 0.5 are typed as `SupabaseClient<Database>`
  (`lib/supabase/server.ts`, `client.ts`): that package's own generic types do not match
  supabase-js 2.1xx and turned every query result into `never`, which is why type checking
  used to be off. A select with a nested relation (`members:chat_members(...)`) is not typed,
  because `Relationships` is empty in the hand-written `database.ts`: cast its rows to a local
  type, as the chat pages do. An update object is typed with the table's `Update` type, not
  `Record<string, unknown>`. `parseBody` returns the schema's output type, so a zod
  `.default()` field is never `undefined`.
- `src/lib/env.ts` stops a build ("Collecting page data") when a required variable is missing
  in that Vercel environment. Preview builds need the variables ticked for Preview as well.
- A member never knows their auth password: every sign-in (name + hashcode, or a direct link)
  sets a new random one first. Members who joined with a sign-up code before codes were
  removed keep their own password until then. Admin login turns them away, so once they are
  signed out they need an invite link and a hashcode.
- The hashcode in a direct link sits after `#`: browsers never send that part, so it is in no
  server log, and the page takes it out of the address bar after reading it. Link previews
  (WhatsApp and the like) only fetch the page; the link is claimed by the POST from Start.
- Hashcodes are compared after NFC, without emoji variation selectors (U+FE0E, U+FE0F) and
  without spaces at the ends: phone keyboards differ in all three. A password set before this
  rule still matches exactly as it was typed.
- An invite link made before `v16.sql` has no `expires_at`, so it never runs out until the
  admin chooses how long to keep it open. Every read of `invite_tokens` uses `*`, so the
  members list still loads before v16 has run.
- Supabase keys: the app uses the legacy `anon` and `service_role` keys, and the JWT signing
  key is HS256. The newer publishable / secret keys and asymmetric signing keys have not
  been tried with `@supabase/ssr` 0.5 (unverified).
- Channel names: `chat:<chatId>`, `call:<chatId>` and the presence name from
  `presenceTopic()` must be spelled the same on both sides. A tab opened before the presence
  name changed (the 2026-11-27 deploy, or a new service-role key) keeps the old name until it
  reloads, so old and new tabs don't see each other online until then. The room dashboards (`admin-rooms:`, `admin-room:`) add a random
  suffix, because newer supabase-js hands back an existing channel of the same name and a
  second `subscribe()` on it throws.
- `profiles.avatar_url` is either a photo URL or a moji choice (`moji:fox:sky`). Never use
  it as an image source: render people with `UserAvatar`.
- The screen lock closes on `visibilitychange` / `pagehide`, not on `blur`: on a phone `blur`
  fires for the address bar and the keyboard, which locked the chat all the time.
- No candidate pool in `webrtc/ice.ts`: a pool kept candidates from a cancelled call and
  handed them to the next one, and the side that answered stayed on "Connecting…".
- `<img>` is used on purpose for previews, call pictures and the image viewer (blob and
  signed links, which the image optimiser cannot fetch); the linter rule is off for it.
- A call that reaches a device late depends on the Realtime connection coming back when the
  app does. The Supabase client reconnects at once when a page becomes visible and its
  connection was closed; a connection that looks open but is dead is only noticed by its
  heartbeat (25 s). Seen only in the browser, not on a real phone (unverified).
- `public/sw.js` is served exactly as written: no build step, no imports. It has to stay at
  the top of the site (its place decides which pages it may act for), and it has no `fetch`
  handler on purpose, so it never sits between a page and the network.
- The list of open windows a service worker gets from `clients.matchAll()` is read-only:
  copy it before sorting.
- With `tailwindcss-animate` installed, `ease-`, `duration-` and `delay-` with an arbitrary
  value in brackets (`ease-[cubic-bezier(…)]`) match two utilities, the transition one and the
  animation one. Tailwind then prints "is ambiguous and matches multiple utilities" in the
  build log and leaves the class out: no CSS at all. Name the property instead
  (`[animation-timing-function:cubic-bezier(…)]`). Named values (`duration-300`) are fine.
- Old names that must stay: `INTERNAL_EMAIL_DOMAIN=rooms.local` is part of every login, and
  the GitHub repository and the Vercel address are still called `veil`.
