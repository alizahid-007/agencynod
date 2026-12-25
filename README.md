# ☀️ AgencyNod

### Your agency's morning operations, organized.

AgencyNod is an open-source AI-powered task management assistant built for agencies.

It brings together client task trackers, emails, and meeting notes to identify what needs attention and turn that information into clear, actionable tasks for virtual assistants.

**The owner stays in control. Every suggested task must be reviewed and approved before an assistant sees it.**

> AgencyNod is an early-stage project under active development. It was called MorningDesk until v0.1.0.

![The Today page: tasks waiting for approval on the left, the chosen task with its steps and source on the right](docs/today.png)

**See every screen first:** open the [click-through file](docs/click-through.html), choose **Download raw file** (the arrow at the top right, 7 MB), then open it in your browser. It walks through the whole app in 56 steps, with made-up clients.

---

## ✨ What is AgencyNod?

Agency owners often manage multiple clients, projects, conversations, deadlines, and virtual assistants.

Important updates get buried in emails, tasks become overdue, and following up on every client can consume valuable time.

AgencyNod aims to simplify this process by preparing a daily overview of what needs attention.

### Key Features

- **Smart Task Monitoring** – Identifies late, stuck, unanswered, and unproven work.
- **AI-Powered Task Suggestions** – Uses Claude to analyze client emails and meeting notes and suggest actionable tasks.
- **Gmail Integration** – Imports relevant client communication using read-only Gmail access.
- **Human Approval Workflow** – Owners review, edit, approve, or reject suggested tasks before assistants see them.
- **Automated Morning Runs** – Prepares daily task lists according to each customer's time zone.
- **Rule-Based Processing** – Continues identifying important work even when AI services are unavailable.
- **Source-Based Verification** – Requires exact source quotes for AI-generated tasks and checks.
- **Task Management Shortcuts** – Navigate and manage tasks using keyboard shortcuts.

---

## 🚀 Getting Started

### Requirements

- Node.js 24 or newer
- npm
- Git

### Installation

Clone the repository:

```bash
git clone https://github.com/alizahid-007/agencynod.git
```

Navigate to the project:

```bash
cd agencynod
```

Install dependencies:

```bash
npm install
```

Start AgencyNod:

```bash
npm start
```

Open your browser:

http://localhost:4880

Create a workspace and select **Use sample clients** to explore the application. No API key, Google account or `.env` file is needed.

Your data is kept in the `data` folder. Stop the server with `Ctrl + C`.

**Windows users:** You can also double-click `start.cmd`.

---

## 🤖 AI Integration – Claude

AgencyNod supports optional Claude integration.

Without an API key, AgencyNod uses fixed rules to identify late, stuck, unanswered, and unproven work.

With Claude enabled, it can additionally analyze emails and meetings and compare completed work against the original request.

### Configuration

1. Create an API key through the Anthropic Claude Console.
2. Set `ANTHROPIC_API_KEY` on the server or in your `.env` file.
3. Copy `.env.example` to `.env` if necessary.
4. Restart the application.
5. Open Settings and enable **Use Claude**.

Claude is disabled for each customer by default. Each customer must enable it through their settings.

### Model and Privacy

AgencyNod currently uses `claude-opus-5-6`.

This model requires Anthropic to retain requests for 30 days.

If its safety system declines a request, another Claude model may answer.

AI costs displayed inside the application are estimates.

---

## 📧 Gmail Integration

AgencyNod supports optional Gmail integration.

The server owner configures the integration once using:

[GMAIL-SETUP.md](GMAIL-SETUP.md)

Each customer can then connect their own Gmail account through Settings.

### Gmail Permissions and Data Handling

- Read-only Gmail access.
- AgencyNod cannot send, modify, or delete emails.
- Only emails involving addresses configured for each client are imported.
- Initial import covers the last 30 days.
- New emails are imported before each run.
- Attachments are not read; only their names are recorded.
- Automatic replies, drafts, spam, and trash are excluded.
- Emails deleted in AgencyNod are not imported again.
- Google access tokens are stored encrypted.

**Important:** Keep a secure backup of your `TOKEN_KEY` separately from your database backup.

The key is read from `TOKEN_KEY`, or generated and stored in `data/token.key` when not configured.

---

## ⚙️ How It Works

| Process | Implementation |
|---|---|
| Import task trackers from Google Sheets or CSV | `importers.js` |
| Import client emails | `gmail.js` |
| Identify late, stuck, and unanswered work | `engine.js`, `findFacts` |
| Generate AI task suggestions and checks | `ai.js` |
| Verify source evidence and apply rule-based fallbacks | `engine.js`, `planClient` |
| Schedule morning runs, retries, and downtime recovery | `engine.js`, `schedule` |

### Reliability and Safety

- Claude does not have tools or direct access to application actions. It can only suggest tasks.
- Instructions hidden inside emails cannot make Claude send or modify anything.
- If Claude or Google fails, processing continues using rules or the last available copy, with the failure reported.
- The `/health` endpoint returns HTTP 503 when a morning run is 45 minutes late.

---

## 📋 Client Task Tracker Format

AgencyNod supports Google Sheet links and CSV files.

| Column | Requirement |
|---|---|
| Client | Required |
| Task | Required |
| Status | Required |
| ID | Optional |
| Assignee | Optional |
| Due | Optional |
| Updated | Optional |
| Requested | Optional |
| Delivered | Optional |

An ID column helps AgencyNod recognize an existing task even when its name changes.

---

## ⌨️ Keyboard Shortcuts

Available on the Today page:

| Shortcut | Action |
|---|---|
| `J` | Move down |
| `K` | Move up |
| `A` | Approve or accept |
| `E` | Edit |
| `R` | Reject or send back |
| `S` | Start task |
| `F` | Finish task |
| `Ctrl + K` | Search tasks, clients, and actions |

Approving, rejecting, and accepting actions can be undone.

---

## 🧪 Testing

Run the test suite:

```bash
npm test
```

The tests run offline, with stand-ins for Google and Claude, and do not touch your data. GitHub also runs them on Linux and Windows for every pull request.

---

## 📁 Project Structure

| Path | What it does |
|---|---|
| `server.js` | Web server, all API routes and permissions |
| `engine.js` | Fixed rules, morning runs and the schedule |
| `ai.js` | The request to Claude |
| `gmail.js` | Google sign-in and email import |
| `importers.js` | Tracker import from CSV and Google Sheets |
| `db.js` | SQLite tables and upgrades |
| `auth.js` | Passwords, tokens and attempt limits |
| `dates.js` | Dates and time zones |
| `sample.js` | The made-up sample clients |
| `public/` | The page: plain HTML, CSS and JavaScript, with no build step |
| `test/` | Tests and the stand-in for Google |

---

## ⚠️ Current Limitations

AgencyNod is still under active development.

The following limitations are known:

- Google Drive integration is not available. Meeting notes must be pasted manually.
- Gmail has only been tested against a stand-in Google service, not a real mailbox.
- One Gmail account is supported per agency.
- Google Sheets must be accessible to anyone with the link.
- Sign-up is open by default. Set `ALLOW_SIGNUP=0` before others can reach the server.
- Payments are not implemented.
- Password reset is not implemented.
- Email verification is not implemented.
- Email notifications are not implemented.
- Only one server process is supported.
- All application data is stored in one SQLite file.
- Claude responses have only been tested against a stand-in server. Their quality has not yet been measured.

---

## 🔐 Production Configuration

Before deploying AgencyNod:

- Create your own workspace first, then set `ALLOW_SIGNUP=0` so strangers cannot create one. Otherwise each new workspace can use your Claude key up to its monthly limit. Assistants can still join by invitation.
- Serve the application over HTTPS.
- Set `SECURE_COOKIES=1`.
- Configure `APP_URL`.
- If running behind a proxy that sets `X-Forwarded-For`, configure `TRUST_PROXY=1`.
- Back up the SQLite database.
- Keep your encryption key secure and maintain a separate backup.

### Environment Variables

| Variable | Default / Description |
|---|---|
| `PORT` | `4880` |
| `HOST` | `127.0.0.1` |
| `DATABASE` | `data/agencynod.db`, or `data/morningdesk.db` if you have one from before the rename |
| `APP_URL` | `http://localhost:4880` |
| `ANTHROPIC_API_KEY` | Empty. Claude stays off without it. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Empty. Gmail stays off without them. |
| `ALLOW_SIGNUP` | On. Set to `0` so that nobody can create a workspace after the first one. |
| `SECURE_COOKIES` | Off. Set to `1` when serving over HTTPS. |
| `TRUST_PROXY` | Off. Set to `1` only behind your own proxy. |
| `TOKEN_KEY` | 32 random bytes in base64, or generated in `data/token.key` |
| `AI_MONTHLY_LIMIT_USD` | `10` per customer. A run in progress can go slightly over. |

Never commit your `.env` file, API keys, encryption keys, or customer data.

---

## 🤝 Contributing

AgencyNod is open source, and contributions are welcome!

Whether you're a developer, designer, agency owner, or SaaS enthusiast, your feedback and contributions can help improve the project.

You can contribute by:

- Reporting bugs.
- Suggesting new features.
- Improving existing functionality.
- Improving documentation.
- Submitting pull requests.

Please read our [Contributing Guidelines](CONTRIBUTING.md) before submitting changes.

- [Report a Bug](https://github.com/alizahid-007/agencynod/issues/new?template=bug_report.md)
- [Suggest a Feature](https://github.com/alizahid-007/agencynod/issues/new?template=feature_request.md)
- [Ask a Question or Share an Idea](https://github.com/alizahid-007/agencynod/discussions)
- [Report a Security Problem Privately](SECURITY.md)
- [Explore Existing Issues](https://github.com/alizahid-007/agencynod/issues)

---

## 🗺️ Project Status

AgencyNod is an early-stage open-source project.

The current focus is improving reliability, expanding integrations, refining AI-generated task suggestions, and making the application more useful for agencies.

See the [roadmap](ROADMAP.md) for what comes next, and [releases](https://github.com/alizahid-007/agencynod/releases) for what has changed. Community feedback and contributions are welcome.

---

## 📄 License

AgencyNod is licensed under the [MIT License](LICENSE).

You are free to use, modify, and distribute the software under the terms of that license.

---

## 🔤 Typeface

AgencyNod uses Hanken Grotesk under the SIL Open Font License.

See [public/FONT-LICENSE.txt](public/FONT-LICENSE.txt) for details.

---

**Built with the idea that every agency deserves a better start to its morning. ☀️**

If you find AgencyNod interesting, consider giving the repository a ⭐ on GitHub!
