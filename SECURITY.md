# Security Policy

## Supported versions

MorningDesk is at an early stage. Only the latest version on the `main` branch gets security fixes.

## Report a vulnerability

**Please do not open a public issue, discussion or pull request for a security problem.**

Report it privately on GitHub: open the [Security tab](https://github.com/alizahid-007/morningdesk/security) and choose **Report a vulnerability**. Only you and the maintainer can see the report.

If that button is missing, open an issue that says only that you have a security report and need a private contact. Leave out every detail.

Please include:

- What an attacker could do.
- Steps to reproduce it, ideally with the built-in sample clients.
- The commit or version you tested, and your settings with the secrets removed.

Never send real client data, passwords, API keys or tokens.

This is a small project without a paid security team or a bug bounty. The maintainer will answer as soon as possible, agree with you when to publish the details, and credit you if you wish.

## What matters most

- Reading or changing another agency's data.
- An assistant seeing suggested tasks, or doing something only the owner may do.
- Getting at Google tokens, API keys, sessions or password hashes.
- Text in an email, tracker or meeting note that runs code in the page, or gets around the owner's approval.

## Known limits

These are already known, so they do not need a private report:

- Sign-up is open by default, so anyone who can reach the server can create a workspace. If Claude is set up, each workspace can spend up to `AI_MONTHLY_LIMIT_USD` a month on the server's key. Create your own workspace, then set `ALLOW_SIGNUP=0`, before you put the server on the internet.
- There is no password reset, email verification or two-step sign-in.
- Sign-up reveals whether an email address already has an account. Attempts are limited.
- Google tokens are encrypted in the database. Client emails, meeting notes and tasks are not, so protect the database file and its backups.
- `SECURE_COOKIES` is off by default so that the app works on `http://localhost`. Turn it on when you serve the app over HTTPS.
