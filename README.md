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

## Check changes

```bash
npm test
```

```bash
npm run typecheck
```

## Run the dashboard on a VPS

On an Ubuntu or Debian server, as root:

```bash
git clone -b claude/magical-mccarthy-tac0g1 https://github.com/noesis-ohms/clinic-chatbot.git /opt/clinic-chatbot
```

```bash
bash /opt/clinic-chatbot/deploy/setup-vps.sh
```

To open the dashboard at a web address, first point a domain's DNS A record at the
VPS, then run the script with it instead:

```bash
DOMAIN=dashboard.example.com bash /opt/clinic-chatbot/deploy/setup-vps.sh
```

It serves https://dashboard.example.com through nginx (if the VPS already runs it)
or Caddy, with a free certificate, and prints a generated password.

The repository is private, so git asks for your GitHub username and a personal
access token. The script installs Node 24 if needed and runs the dashboard as the
`clinic-dashboard` systemd service under its own user, listening on 127.0.0.1:3001.
Run it again to update. Without `DOMAIN`, open the dashboard through a tunnel from
your computer:

```bash
ssh -L 3001:127.0.0.1:3001 root@your-server
```

then browse http://localhost:3001.

## How it works

| File | What it does |
| --- | --- |
| `faq.md` | The clinic's answers. The only source of facts the bot has. |
| `agents/` | The four agent prompts and the rules they share. |
| `src/bot.ts` | Routes each question to an agent, then gets that agent's reply from Claude. |
| `src/prompt.ts` | Puts the shared rules, agent prompt and FAQ together; the router's prompt. |
| `src/log.ts` | Writes and reads the chat log, masking personal details. |
| `src/stats.ts`, `src/dashboard.ts`, `public/` | The dashboard. |
| `src/cli.ts` | Terminal chat for trying the bot. |
| `src/import-harga.ts` | Puts prices and panels from the clinic system's exports into `faq.md`. |
