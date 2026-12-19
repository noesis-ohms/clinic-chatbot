# clinic-chatbot

A chatbot that answers a clinic's frequently asked questions. Four agents share the
chat, each with its own topic. They answer only from [`faq.md`](faq.md), give no
medical advice, and send emergencies to 999. A dashboard shows how the bot is doing.
WhatsApp and Telegram are the planned channels; for now it runs in a terminal.

## The agents

Each agent is a Markdown prompt in [`agents/`](agents/). For every message, a router
picks the agent whose topic fits, then that agent answers.

| Agent | Handles |
| --- | --- |
| Kak Liza | Greetings, opening hours, location, services, anything general (the default) |
| En Razak | Appointments, walk-in, queues, what to bring |
| Kak Nina | Prices, payment, insurance and company panels |
| En Ahmad | Emergencies, medical questions, complaints, asking for a person |

[`agents/peraturan-bersama.md`](agents/peraturan-bersama.md) holds the rules every
agent follows (FAQ only, no diagnosis, emergencies first, say it is an automated
assistant). Edit an agent's file to change how it talks; its `bidang:` line is what
the router reads to decide who answers.

## Set up

Needs Node.js 24.

```bash
npm install
```

```bash
cp .env.example .env
```

The bot uses Claude Haiku 5.5, the low-cost model. To use another, set
`CLAUDE_MODEL` in `.env` (for example `claude-sonnet-5-5`); the dashboard prices each
message by the model it used. The shared rules and the FAQ are cached once for all
four agents, so after the first message only a small part of each prompt is billed
in full.

Put your Claude API key in `.env`, then fill in `faq.md`: replace every `[ISI: ...]`
with the clinic's real details. The bot says it doesn't know anything left unfilled.

## Update prices

Prices, medicines and panels come from the clinic system's exports. Export the
service listing (XLSX), inventory listing (CSV) and coverage payor report (XLSX),
then run, with the branch name as it appears in the exports:

```bash
npm run import-harga -- --cawangan "KLINIK TERATAI AL-FATIH" --servis service_listing_report.xlsx --ubat inventory_listing_report.csv --panel coverage_payor_report.xlsx
```

This rewrites only the marked sections of `faq.md`. It leaves out panel billing
codes, payment steps, promotions and discounts, items not for sale, controlled
medicines, and anything priced at zero, and prints what it left out so you can
check. Cost prices and stock are never copied. Keep the exports themselves out of
the repository.

## Try it

```bash
npm run chat
```

```bash
npm run chat -- "Pukul berapa klinik buka?"
```

Add `--faq tests/fixtures/sample-faq.md` to try it against a made-up example clinic.

## Dashboard

```bash
npm run dashboard
```

Open http://127.0.0.1:3001. It shows conversations per day and per agent, messages
that need staff (emergencies, complaints, bookings), questions the FAQ could not
answer, response time and estimated API cost. It refreshes every 30 seconds.

To see it before there are real chats, use the made-up demo log:

```bash
npm run demo-log
```

```bash
npm run dashboard -- --log data/demo-log.jsonl
```

The terminal chat writes each question and reply to `data/chat-log.jsonl`. It holds
patients' messages, so it stays out of git and only your user can read it; IC
numbers, phone numbers and e-mails a patient types are masked before saving. The
dashboard opens on this computer only. To open it on another address, set `HOST`
and `DASHBOARD_PASSWORD` in `.env` (it refuses to start without the password).

### Accounts

With `DASHBOARD_PASSWORD` set, everyone signs in with their own account.

- **First time**: the sign-in page asks for `DASHBOARD_PASSWORD` once, to create the first account. That account is the **owner** (pemilik). After that the password is no longer used to sign in.
- **Roles**: master admin can do everything and manage people; **pengurus** (manager) everything except people; **staf** Ringkasan, Peti masuk and Perlu tindakan, not Latih bot. There can be several master admins, but only the owner can make or change a master admin, and nobody else can change the owner's account.
- **Adding people**: in **Pengguna**, press **Jemput pengguna**, pick their role, and send them the link (copy it, or **Hantar di WhatsApp**). They choose their own name, user name and password. A link works once, for 7 days, and can be cancelled while unused. Only a hash of it is stored, so it is shown once.
- **Pengguna** also changes roles, resets passwords and turns accounts off. A turned-off account, or a changed password or role, signs that person out at once. **Profil** (your name at the bottom of the menu) changes your own name and password.
- Accounts and unused invites live in `data/pengguna.json` (scrypt-hashed passwords) and sessions in a signed 7-day cookie. Ten wrong passwords or invite links from one address block that address for 15 minutes.
- Staff replies in Peti masuk show who sent them.
- The side menu (Ringkasan, Perlu tindakan, Soalan tiada FAQ, Peti masuk, Latih bot, Pengguna) is on every page; Peti masuk and Latih bot show it as a narrow rail. The font is Figtree (SIL Open Font License, `public/fon/OFL.txt`), served from the dashboard itself.

## The bot's brain (Otak bot)

The bot learns from its chats, but only what staff approve.

- **Suggest**: once a week (or with the **Cadang sekarang** button in Latih bot → Otak), Claude reads the last 7 days of chats and proposes lessons: answers to questions the FAQ doesn't cover, and reply-style rules. It never invents clinic facts: when it doesn't know the answer, the box is left empty for staff to fill.
- **Approve**: in **Latih bot → Otak**, each proposal has **Lulus** / **Tolak**, and its text can be edited first. Staff can also add lessons by hand.
- **Use**: approved lessons are saved in `data/otak.json` and the bot uses them from the next message, with no deploy. They count as newer than `faq.md`, so when the two disagree the lesson wins; move lessons that stay true into `faq.md` from time to time.

Suggestions need `ANTHROPIC_API_KEY` in the dashboard's environment (Docker Compose passes it on). Without it, staff can still add lessons by hand. In a terminal: `npm run chat -- --otak data/otak.json`.

## Chats that need staff

When a patient needs a person (to change or cancel an appointment, a complaint, test results, or asking for staff), the bot asks for their full name and e-mail so staff can follow up (never in an emergency, where it only says to call 999).

- The dashboard's **Perlu tindakan staf** list has one row per chat and shows the patient's WhatsApp number (it opens the chat in Peti masuk), the kind of case, and the name and e-mail once given. The chat log keeps the number only on these messages.
- Tick **Selesai** when a case is settled: the row keeps who ticked it, when, and an optional note (`data/kes.json`). The list shows **Belum selesai** by default; **Semua** shows the settled ones too.
- Each new case is e-mailed to the clinic, and again when the name and e-mail arrive. The e-mail has the contact details, the kind of case and a link to the chat; never the message text or health details.
- Turn e-mails on with `bash deploy/setup-email.sh` on the VPS: it asks for the Gmail address that sends them, its app password (typed hidden) and the address to send to (default teratai.medik@gmail.com).

## Analisis chat (weekly analysis and export)

Managers and up open **Analisis chat**. Once a week, for each branch, Claude reads the last 7 days of
chats and writes why patients asked but did not book, what the clinic lacks, and what to do next week.
The numbers (conversations, asked about appointments or prices, booked) are counted by code, not by Claude.
Lessons it proposes go to Otak bot as suggestions: the bot uses none until staff approve them.
"Jana sekarang" runs it at once. `ANALISIS_MODEL` picks another Claude model for it (default: `CLAUDE_MODEL`).

**Eksport chat** downloads chats between two dates as CSV for Excel or Google Sheets. It has no phone
numbers, names or e-mails, but it is still patients' messages: keep the file private.

## Latih bot (improve the bot from the dashboard)

The dashboard's **Latih bot** page has four parts:

- **Sembang**: a chat with Claude about the bot. It reads the FAQ, the reply style, the safety rules and last week's chats, answers staff in plain Malay, and proposes changes to the FAQ or the reply style. Each proposal shows the old and new text; nothing changes until staff press **Guna**. Needs `ANTHROPIC_API_KEY` in the dashboard.
- **FAQ** and **Gaya balasan**: edit `faq.md` and `gaya.md` directly. Every save keeps the previous version (last 30, under **Versi lama**) so it can be put back.
- **Otak**: the brain's lessons (above).

Saved edits live in the data volume (`data/faq.md`, `data/gaya.md`) and the bot uses them from the next message, without a deploy. Once a file has been edited there, that copy wins over the repository's: to change it in git later, copy it out of the data volume first, or delete `data/faq.md` to go back to the repository's version. The safety rules in `agents/peraturan-bersama.md` (medical questions, emergencies, privacy) are not editable from the dashboard.

## Peti masuk (staff answer WhatsApp from the dashboard)

The dashboard's **Peti masuk WhatsApp** page lists every WhatsApp chat, with the patient's, the bot's and staff messages and their ticks (sent, delivered, read). Staff can answer from there, on a computer or a phone browser.

- When staff reply, the bot stops answering that chat for 12 hours. **Ambil alih** / **Serah kepada bot** switch it by hand.
- WhatsApp allows ordinary replies only within 24 hours of the patient's last message; after that the page says so and hides the box.
- The WhatsApp service owns the chats (`data/inbox.json`, readable by its owner only; chats quiet for 60 days are dropped) and the WhatsApp key. The dashboard reaches it on port 3003, which Traefik does not route, with `INBOX_TOKEN` (made by `deploy/setup-docker.sh`).

## Pictures from patients

When a patient sends a picture on WhatsApp, the bot fetches it from Meta, makes it smaller (at most 1280 pixels a side,
as a JPEG, so it costs fewer tokens) and shows it to Claude with its caption. Its real type is read from the file itself.
The bot reads clinic papers (appointment cards, receipts, panel letters) but never diagnoses from photos of the
body, wounds, medicine or test results: it says a doctor needs to see the patient. Staff see the picture in
Peti masuk for 7 days; then it is deleted (`data/media/`, or the branch's own folder). The chat log keeps only
"[Gambar]" and the caption. Voice messages, videos and documents still get a "please type" note.

## Jadual doktor (doctor roster)

The bot answers "which doctor is on duty" from the roster for the next two weeks. It never guesses a day that is not on it.

- **From KlinikOS (best):** the dashboard reads KlinikOS's published roster (`/api/public/v1/website-roster`) every 30 minutes. In KlinikOS, make a website connection for the branch (`php artisan klinikos:website-connection create ... --branches=KTRAF`), then on the VPS run `bash deploy/setup-klinikos.sh` and paste its `kow_` token there (never in chat). Each month, press **Publish to Website** on KlinikOS's doctor roster.
- **By hand:** on **Jadual doktor**, a manager or master admin uploads the roster Excel that KlinikOS downloads (DAY | DATE | AM | PM).

Each month is replaced whole by the newest source that has it. The roster is kept in `data/roster.json`.

## Cawangan (branches)

One system serves every branch. Each branch has its own WhatsApp number, FAQ, Otak bot lessons, doctor roster,
Peti masuk and chat log; the agents, safety rules, reply style and staff accounts are shared.

- Teratai is the main branch. Its data stays in `data/` and its settings come from `.env`.
- Other branches live in `data/cawangan/<id>/`, listed in `data/cawangan.json`. Add them on the dashboard's
  Cawangan page (master admin): name, WhatsApp phone number ID, Fatih branch ID, KlinikOS branch ID, staff e-mail.
- A branch's FAQ starts from `faq-<id>.md` in the repository (e.g. `faq-tropika.md`), or `faq-baru.md`.
  Staff then edit it in Latih bot while that branch is picked in the side menu.
- The WhatsApp bot answers each message as the branch whose number it came to (Meta's phone number ID). All
  numbers sit in the same Meta app, so one token and one webhook serve them all. No restart is needed.
- KlinikOS: one token can cover several branches (`--branches=br-teratai,br-tropika`); each shift goes to the
  branch whose KlinikOS ID matches, and anything unmatched to Teratai.

## Check changes

```bash
npm test
```

```bash
npm run typecheck
```

## Run the dashboard on a VPS

On a VPS that already runs Traefik in Docker (as Hostinger's Docker templates do),
as root:

```bash
git clone -b claude/magical-mccarthy-tac0g1 https://github.com/noesis-ohms/clinic-chatbot.git /opt/clinic-chatbot
```

```bash
bash /opt/clinic-chatbot/deploy/setup-docker.sh
```

The repository is private, so git asks for your GitHub username and a personal
access token (read-only access to this repository is enough). The script finds
Traefik's network and the host name it already serves, writes them and a generated
password into `.env`, and starts the dashboard at `https://<that host>/dashboard/`.
It prints the link and password. The chat log is kept in a Docker volume. To update,
run `git -C /opt/clinic-chatbot pull` and the script again.

For a VPS without Docker, `deploy/setup-vps.sh` installs Node and runs the dashboard
as a systemd service instead; see the comments at its top.

## WhatsApp

The bot answers on WhatsApp through Meta's WhatsApp Cloud API (`src/whatsapp.ts`).
You need a Meta app with the WhatsApp product, its Phone number ID, an access token
and the app secret, plus a Claude API key. On the VPS, after the dashboard is set up:

```bash
bash /opt/clinic-chatbot/deploy/setup-whatsapp.sh
```

It asks for each key (typed in hidden), stores them in `.env`, starts the bot next to
the dashboard and prints the webhook URL and verify token to enter in Meta's
WhatsApp > Configuration page, where you also subscribe to the `messages` field.

The webhook checks Meta's signature on every request. Each number's chat keeps
its last 10 messages for 30 minutes, in memory only; one number can send 20
messages an hour. The log stores a pseudonym, never the phone number, and masks
IC numbers, e-mails and phone numbers in what patients write. Only text is read:
other messages get a short note asking the patient to type.

## Appointments through Fatih

On WhatsApp, En Razak can send an appointment request to the clinic system
Fatih (fatihclinic.app). He asks for the day, morning, afternoon or evening,
the patient's name and, optionally, the reason and doctor, then repeats them
back. Only after the patient answers "ya" does the bot send the request.

Fatih finds the patient by their WhatsApp number, saves the request for staff
to confirm and emails the branch's staff and the doctor in charge. A number
Fatih does not know is not booked: staff get an email to call them back. The
bot never says an appointment is confirmed.

When staff confirm or decline the request in Fatih, Fatih posts the news,
signed with the same token, to `/whatsapp/fatih/appointment`, and the bot
messages the patient. WhatsApp allows free text only within 24 hours of the
patient's last message. After that the bot needs an approved template, named
in `WHATSAPP_TEMPLATE_APPOINTMENT` (language `WHATSAPP_TEMPLATE_LANGUAGE`,
default `ms`), whose body has two fields: the branch, then the news.

Turn it on with `bash deploy/setup-fatih.sh` on the VPS. It makes a secret
token and shows it, with the address for updates: put them in Fatih as
`CHATBOT_API_TOKEN` and `CHATBOT_NOTIFY_URL`.
Without `FATIH_URL`, `FATIH_TOKEN` and `FATIH_BRANCH_ID`, booking stays off
and En Razak explains how to book instead.

## How it works

| File | What it does |
| --- | --- |
| `faq.md` | The clinic's answers. The only source of facts the bot has. Editable on the dashboard (Latih bot). |
| `gaya.md` | How replies sound: length, tone, form. Editable on the dashboard (Latih bot). |
| `agents/` | The four agent prompts and the rules they share. |
| `src/bot.ts` | Routes each question to an agent, then gets that agent's reply from Claude. |
| `src/prompt.ts` | Puts the shared rules, agent prompt and FAQ together; the router's prompt. |
| `src/log.ts` | Writes and reads the chat log, masking personal details. |
| `src/stats.ts`, `src/dashboard.ts`, `public/` | The dashboard. |
| `src/cli.ts` | Terminal chat for trying the bot. |
| `src/whatsapp.ts` | WhatsApp webhook: receives patients' messages and sends the bot's replies. |
| `src/import-harga.ts` | Puts prices and panels from the clinic system's exports into `faq.md`. |
