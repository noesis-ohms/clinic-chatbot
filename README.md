# clinic-chatbot

A chatbot that answers a clinic's frequently asked questions. It answers only from
[`faq.md`](faq.md), does not give medical advice, and sends emergencies to 999.
WhatsApp and Telegram are the planned channels; for now it runs in a terminal.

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

## Try it

```bash
npm run chat
```

```bash
npm run chat -- "Pukul berapa klinik buka?"
```

Add `--faq tests/fixtures/sample-faq.md` to try it against a made-up example clinic.

## Check changes

```bash
npm test
```

```bash
npm run typecheck
```

## How it works

| File | What it does |
| --- | --- |
| `faq.md` | The clinic's answers. The only source of facts the bot has. |
| `src/prompt.ts` | The bot's rules: answer from the FAQ, no diagnosis, emergencies first. |
| `src/bot.ts` | Sends the question, recent chat and FAQ to Claude and returns the reply. |
| `src/cli.ts` | Terminal chat for trying the bot. |
