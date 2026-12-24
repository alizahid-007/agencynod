# MorningDesk

A morning task list for agencies. It reads each client's task tracker, emails and meeting notes, then writes clear tasks for virtual assistants. The owner approves every task before an assistant sees it.

"MorningDesk" is a working name. This is an early version.

## Start

It needs Node.js 24 or newer.

```
npm install
npm start
```

Open http://localhost:4880, create a workspace and choose "Use sample clients". On Windows you can double-click `start.cmd`.

## Shortcuts

On the Today page: `J` and `K` move through the list, `A` approves or accepts, `E` edits, `R` rejects or sends back, `S` starts and `F` finishes. `Ctrl K` searches tasks, clients and actions. Approving, rejecting and accepting can be undone.

## Turn on Claude (optional)

Without a key, fixed rules find late, stuck, unanswered and unproven work. With one, Claude also reads emails and meetings and compares finished work with the request.

1. Create an API key in the Claude Console and set `ANTHROPIC_API_KEY` on the server, or in a `.env` file (copy `.env.example`). Git ignores `.env`; never commit it.
2. Restart, then tick "Use Claude" in Settings. It is off for each customer until their owner turns it on.

It uses `claude-opus-5-6`, which requires Anthropic to keep requests for 30 days. If its safety system declines a request, another Claude model may answer. Costs shown in the app are estimates.

## Connect Gmail (optional)

The server owner sets it up once with [GMAIL-SETUP.md](GMAIL-SETUP.md). Each customer then connects their own Gmail in Settings.

- It asks for read-only access. It cannot send, change or delete email.
- Only email to or from the addresses entered for each client is imported: the last 30 days, then new email before every run. Attachments are not read, only named.
- Automatic replies, drafts, spam and trash are left out. An email deleted in MorningDesk is not imported again.
- Google access is stored encrypted. The key is `TOKEN_KEY`, or `data/token.key` when that is not set. Keep a copy of it apart from the database backup.

## How it works

| Step | File |
|---|---|
| Reads the tracker (Google Sheet link or CSV) | `importers.js` |
| Imports client email from Gmail | `gmail.js` |
| Finds late, stuck and unanswered work with fixed rules | `engine.js`, `findFacts` |
| Asks Claude for tasks and checks | `ai.js` |
| Drops anything without an exact quote from a source, and fills gaps with the rules | `engine.js`, `planClient` |
| Runs each morning in the customer's time zone, retries, and catches up after downtime | `engine.js`, `schedule` |

- Claude has no tools. It can only suggest tasks, so text hidden in an email cannot make it send or change anything.
- If Claude or Google fails, the run still finishes with the rules or the last copy, and says so.
- `/health` returns 503 when a morning run is 45 minutes late. Point an uptime monitor at it to be told when something breaks.

## Tracker columns

Client, Task and Status are required. ID, Assignee, Due, Updated, Requested and Delivered are used when present. An ID column lets you rename a task without it looking new.

## Test

```
npm test
```

## Limits

- Google Drive is not connected, so meeting notes are pasted in.
- Gmail has been tested only against a stand-in for Google, not a real mailbox.
- One Gmail account for each agency.
- A Google Sheet must be viewable by anyone with its link.
- No payments, password reset, email verification or email alerts yet.
- One server process only. All data is in one SQLite file.
- Claude's answers have been tested only against a stand-in server, so their quality is not yet measured.

## Before putting it online

Serve it over https and set `SECURE_COOKIES=1` and `APP_URL`. Behind a proxy that sets `X-Forwarded-For`, set `TRUST_PROXY=1`. Back up the database.

| Setting | Default |
|---|---|
| `PORT`, `HOST` | 4880, 127.0.0.1 |
| `DATABASE` | `data/morningdesk.db` |
| `APP_URL` | `http://localhost:4880` |
| `TOKEN_KEY` | 32 random bytes in base64, or made for you in `data/token.key` |
| `AI_MONTHLY_LIMIT_USD` | 10 for each customer. A run in progress can go slightly over |

## Typeface

Hanken Grotesk, under the SIL Open Font License (`public/FONT-LICENSE.txt`).
