# Beatrix

Named Beatrix since 2026-11-24 (was Sol Ring, first Mana Transfer). The assistant is also called Beatrix.
Only what people see was renamed: the repo, folder, Pages project, D1 database, old address `solring.ndex.us`, app id `us.ndex.solring`,
Xcode target `SolRing` and the browser storage key `solring-code` keep the old name on purpose.

Paul's personal assistant, monitored by Katherine (his PA). Live: https://beatrix.ndex.us (solring.ndex.us still works)

- **Paul** chats with Beatrix (an AI). Questions get answered; anything that needs doing becomes a task for Katherine.
- **Katherine** sees the whole conversation, works the task list, writes to Paul as herself, and keeps private notes.
  She picks who answers Paul: **Auto** (Beatrix replies at once), **Review** (nothing reaches Paul until she approves or edits it), **Off** (Beatrix silent).
- **The moderator** (Vincent) works out of sight through one private link: everything Katherine has, plus Devices, delete any message or task, Wipe all, and Beatrix's reply count. What he writes to Paul goes out as Beatrix (`messages.edited = 2`); his edits, private notes and name are never sent to Paul or Katherine, and nothing on the front mentions an admin. The privacy text on `/about/` still says the person who runs the service can read messages; keep that true.
- Beatrix cannot act in the world (no email, calendar, calls). It only talks and hands work to Katherine.

## How it is built
Static page (`public/index.html`) + one Cloudflare Pages Function (`functions/api/[[path]].js`) + D1 (`schema.sql`).
The model is Cloudflare Workers AI (free daily allowance, `[ai]` binding). If the model fails or the allowance runs out,
Paul's message becomes a task for Katherine instead.

**Sign-in has no codes** (Vincent's rule: no friction, nothing to type). A browser or app makes a random token once
(`beatrix-device` in its storage; the server keeps only its SHA-256 in `devices`) and shows two buttons, "I'm Paul" / "I'm Katherine".
While enrolment is open (`settings.enroll_until`), the first device to ask for a free seat gets it at once; any other device waits
until Vincent taps Allow in the admin Devices panel. Admin can remove a device there. The app cannot read the phone's own number
(iOS never allows it), so nothing asks for one. Vincent's admin sign-in is still his magic link (`ADMIN_CODE`), in `~/tmp/solring-codes.txt`;
the old `PAUL_CODE` / `KAT_CODE` links still work as a back door.

## Commands
- `./deploy.sh` applies the schema and deploys (pastrami Cloudflare token).
- `./domain.sh <name>` adds `<name>.ndex.us` as an address for the site (solring and beatrix were both added 2026-11-24).
- `./reset.sh yes` wipes all messages, tasks and settings on the live site (the admin Wipe all button does the same from the page, keeping settings).
- Local: `npx wrangler pages dev` after removing the `[ai]` block from `wrangler.toml` (the binding needs a remote
  session and fails to start); local codes are in `.dev.vars`.

## Logo and look
Original flat SVG drawn by `make_logo.py`: a letter B, one stem in and two bowls out, the lower one bigger ("Ask once. Get more.").
`python3 make_logo.py` rewrites `public/logo.svg` + `logo-full.svg`; the PNG app icons are `logo-full.svg` rendered with `qlmanage` and resized with `sips`.
Palette: indigo `#241b4d`, marigold `#ffb81c`, coral `#ff6b4a`, cream `#fff3d6`; headings in a serif stack. The page's look lives in the "Beatrix look" block at the end of its style sheet.

## Phone apps
`ios/` and `android/` are thin shells that load https://beatrix.ndex.us; a web deploy updates both with no store release.
App id `us.ndex.solring`. Sign-in inside the app is the same one tap on a name. **Build on GitHub Actions only, never on the laptop.**
- **Android** (plain Java, one WebView activity, minSdk 26; CI supplies Gradle 8.9). The `android` workflow uploads a debug APK
  artifact (`solring-debug-apk`) that installs directly on a phone.
- **iOS** (XcodeGen `project.yml` + one SwiftUI file). The `ios` workflow builds unsigned for the simulator only. A real iPhone or
  TestFlight needs an Apple Developer account ($99/yr) and signing in CI. Until then: Safari > Share > Add to Home Screen.
- The repo is **public** (since 2026-11-24) so Actions is free; keep codes and keys out of it. Both builds passed that day.
- Android download for a phone: https://github.com/vincentrosso/solring/releases/latest/download/Beatrix.apk (after an Android change: download the `solring-debug-apk` artifact and publish it as `Beatrix.apk` in a new release).

## Public page
`public/about/index.html` is the only page open to the world: what the app is, privacy (`/about/#privacy`), help (`/about/#support`).
It lists no contact address on purpose; the App Store will want one.

## Store builds
Both run by hand from the Actions tab (or `gh workflow run <name> --ref main`). All signing material is in repo secrets, with copies on the owner's Mac.
- **`ios-release`**: archives with the newest Xcode on the runner, signs manually and uploads to App Store Connect with `altool`
  (first upload 2026-11-24). The App Store Connect API key is role App Manager, which **cannot use Xcode's cloud signing**
  ("Cloud signing permission error"), so the distribution certificate and the "Beatrix App Store" profile were created through the API
  (they expire 2027-11-25; files in `~/tmp/solring-ios-signing/`). Build number = 100 + run number. Apple details: `~/tmp/solring-apple.txt`.
- **`android-release`**: signed `.aab` (for Google Play) and `.apk`, artifact `beatrix-android-release`; last copies in `dist/` (gitignored).
  Upload key: `~/tmp/solring-android-upload.p12`, details in `~/tmp/solring-android.txt`. versionCode = 100 + run number.
- **App Store listing (2026-11-24):** version 1.0, build 104 attached; description, keywords, category Productivity, age rating, free price,
  all territories, review notes and three screenshots (`store/screenshots/`, headless Chrome at 500 px wide, the narrowest it honours)
  were set through the API. The scripts hold contact details, so they live outside this public repo in `~/tmp/solring-store/`.
  **Submitted for review 2026-11-24 22:40 PT** (version 1.0, build 104). App Privacy has no API: the owner published it on the website
  (Other User Content + User ID, App Functionality, linked, no tracking). China mainland is off the country list, because it demands a
  security assessment and an AI-content filing. Until review ends, the demo chat stays on the live site (admin Wipe all removes it) and
  enrolment stays open (ends 2026-12-01) so the reviewer can tap "I'm Paul". Check state with `~/tmp/solring-store/state.py`.
- **Not done:** no Google Play developer account exists, so nothing is on Play. On Apple the build is uploaded but not submitted:
  the listing still needs screenshots, description, age rating, privacy answers and review contact, and a web-view-only app risks
  rejection under guideline 4.2.

## Screens (2026-11-25)
A bottom bar is the top-level menu: Chat, Requests (Tasks for staff), Calendar, More. Calendar is a month grid of every task with a due date;
tap a day to list and add. More holds who you are, About / Privacy / Help, Sign out (a device calls `POST /api/leave`, which deletes its row),
and for the moderator the Devices panel, AI usage and Wipe all. `#tab=tasks|calendar|more` opens on that tab. On a wide screen Chat stays on the left.
While enrolment is open every device that taps a name gets in at once; the earlier one-seat rule stranded the App Store reviewer.

## Forwarded texts

Texts (login codes) are forwarded here and shown at once. Built 2026-11-28; working from an iPhone (about 1 s) and from the Mac (2 to 4 s).

**The address.** `https://beatrix.ndex.us/api/text/<TEXT_KEY>`. `TEXT_KEY` is a Pages secret (`wrangler pages secret put TEXT_KEY`) and the
only credential: a wrong key gets a 404, and anyone holding the address can read the codes. The key is never in this repo.

| Call | What it does |
|---|---|
| `POST` | Stores a text. JSON `{"text": "...", "sender": "..."}` or a plain-text body. Field names are matched without regard to case; with no `text` field the other fields are joined. Empty text is refused (400). |
| `GET` | A live page: the newest code in large type, its age in seconds, click to copy. It asks for new texts every 1.5 s. |
| `GET ?json=1` | The newest five texts as JSON, for a program. |

**Where it is stored and shown.** Table `texts` (`schema.sql`). Only the moderator sees it: More, Forwarded texts, with a button that copies
the address, a Delete per row, and "Last attempts" (the last 12 calls: time, outcome, method, type, length, a short sample; kept in
`settings.text_hits`). Wipe all clears the texts. The same text arriving twice within ten minutes is stored once, so a phone and a Mac can
both send it.

**Sender 1: iPhone Shortcuts.** Shortcuts, Automation, new, Message. Set "Message contains" to a word in the text (`ClubWPT`), Run
Immediately, then one action: Get Contents of URL, method POST, request body JSON, one field `text` = Shortcut Input.
- **Do not set a Sender.** With a Sender condition the automation never fired; removing it fixed it at once.
- Pressing the play button to test sends an empty text (a 400 in Last attempts). That is expected: there is no message to pass.
- A blank field name in the JSON body arrives as `{"": "..."}`. The server copes, but name the field `text`.
- iOS gives apps no access to texts, so the Beatrix app itself cannot do this. Only a Shortcuts automation can.

**Sender 2: the Mac** (`tools/beatrix_textfwd.py`, for a Mac signed in to the same Messages account). It reads
`~/Library/Messages/chat.db` read-only every 1.5 s, posts each new incoming text containing a configured word, puts the code on the
clipboard and shows a notification.
- Config `~/.config/beatrix/textfwd.json`: `{"url": "<the address>", "match": ["ClubWPT"], "sender": "<name>"}`. State (last row handled)
  in `textfwd.state` beside it; on first run it starts from now, with no backlog.
- Run it from a launchd agent (`RunAtLoad`, `KeepAlive`, `ThrottleInterval` 30) with output to a log file.
- **The Python binary that runs it needs Full Disk Access** (System Settings, Privacy & Security). Without it sqlite says "authorization
  denied"; the script then exits so launchd restarts it with the new rights. Grant it to the real binary, not a shim.

**When a text does not arrive, look before changing anything.** Open More, Forwarded texts, Last attempts.
- No row at all: the sender never called. On an iPhone that is the automation's trigger (see Sender above), not the server.
- A row with a 400 or a wrong shape: the body is wrong; the sample shows what came.
- A row "saved": it worked; look at the list above it.

**Not built.** Nothing reads the codes back out for another program yet (`?json=1` is there for that).

## Paul's texts (built 2026-11-28)

A second, separate address takes the texts that arrive on **Paul's own phone**: `POST /api/inbox/<PAUL_TEXT_KEY>` (its own Pages secret;
same JSON as above, plus an optional `"kind": "call"` for later). Paul sets the forwarding up on his phone himself.

- **A rule decides what is kept** (More, Paul's texts; Paul, Katherine or the moderator can change it): keep all, keep only texts that
  contain one of a list of words or senders (the default, with an empty list, so nothing is kept until someone adds words), or keep none.
  A dropped text is never stored; the attempt log records only its outcome and length.
- **What is kept** goes in table `inbox` and shows to Paul, Katherine and the moderator, each with Delete and "Make it a request".
- **Beatrix sorts each kept text** (unless the assistant is Off): a text that needs doing (appointment, bill, delivery, a person's request)
  becomes a request for Katherine with a due date; codes, marketing and chit-chat are marked "nothing to do". The text goes to the same
  Workers AI model as the chat, within the same daily cap.
- **Paul's iPhone:** a Shortcuts message automation as in "Sender 1" above, posting to this address. An automation needs a "Message
  contains" value; to forward everything, one automation per common letter works but is clumsy, so prefer a few words on the phone or
  "contains a space", and let the rule here do the filtering. Untested on his phone as of 2026-11-28.
- Wipe all clears it.

## The assistant's phone number (built 2026-11-28; no number bought yet)

A Twilio number Paul can give out ("call my assistant"), which is also where his own phone sends the calls he does not answer (carrier
call forwarding on no answer). An iPhone gives no app access to calls, so a number that answers is the only way to take them.

Twilio posts to three addresses under `/api/phone/<PHONE_KEY>` (a Pages secret; the moderator's state carries the full address as `phone_url`):

| Address | Set in Twilio as | What it does |
|---|---|---|
| `.../voice` | the number's "a call comes in" webhook | Logs the call, says the greeting (`settings.phone_greeting`, or the built-in one), records up to 2 minutes. |
| `.../recorded` | nothing (the greeting points to it) | Stores the voicemail, writes it out with Workers AI Whisper (free), then Beatrix sorts it like a text. |
| `.../sms` | the number's "a message comes in" webhook | Stores a text sent to the number and sorts it. |

Everything that reaches the number is kept, whatever the rule for Paul's own texts says, and shows under More, "Paul's texts and calls":
"Called the assistant line. No message left." or "Voicemail, 23 s: <the words>" with a link to listen. A call that came through Paul's own
phone is marked so. `POST /api/inbox/phone {number, greeting}` (moderator) sets the number shown on that screen and the greeting.
Tested 2026-11-28 with made-up Twilio calls and a spoken test file (written out correctly, and a dated request made); no real call yet.
The column `inbox.ref` was added to the first database by hand (`ALTER TABLE inbox ADD COLUMN ref TEXT`).

**Live since 2026-11-28.** The number is a Twilio local number in area code 651; the account and its keys are outside
this repo. Twilio serves a recording only to a signed-in caller, so the function fetches the audio with an API key held
in the Pages secrets `TWILIO_KEY_SID` and `TWILIO_KEY_SECRET` (revocable in the Twilio console; not the account token).
Without them a voicemail is stored as "could not be written out". Twilio would not sell a number until the account
had a verified phone and an approved customer profile. While the account is a trial, callers hear a trial notice and
only verified numbers can reach the line.
