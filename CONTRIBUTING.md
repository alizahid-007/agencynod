# Contributing to MorningDesk

Thank you for your interest in contributing to MorningDesk!

MorningDesk is an open-source project, and contributions from the community are welcome.

## How to Contribute

1. Fork this repository.
2. Clone your fork locally.
3. Create a new branch for your changes.
4. Make your changes and test them.
5. Commit your changes with a clear message.
6. Push your branch.
7. Open a Pull Request describing your contribution.

## Reporting Bugs

Please open a GitHub issue and include:
- A clear description of the problem.
- Steps to reproduce the issue.
- Expected behavior.
- Actual behavior.
- Screenshots or error logs, if applicable.

## Suggesting Features

Open a feature request describing:
- The problem you want to solve.
- Your proposed solution.
- Why it would be useful.

## Asking Questions

Use [Discussions](https://github.com/alizahid-007/morningdesk/discussions) for questions, early ideas and showing what you made.

## Development

- Node.js 24 or newer is required.
- Run `npm install` to install dependencies.
- Run `npm test` before submitting changes. The tests need no internet, API key or Google account, and they never touch your `data` folder.
- Run `npm start`, open http://localhost:4880, create a workspace and choose **Use sample clients** to try your change. No `.env` file is needed.
- To work with a throwaway database, set `DATABASE`, for example `DATABASE=data/dev.db`, in your `.env`.
- There is no build step. The files in `public` are served as they are.
- The [project structure](README.md#-project-structure) shows where everything lives.

### Please keep to these rules

- Assistants see only what the owner approved.
- Every database query on customer data filters by workspace (`ws`).
- Text from emails, trackers and people goes through `esc()` before it is put in the page.
- The page's security policy blocks inline styles, inline scripts and outside files. Use a class in `style.css` or an action in `app.js`.
- Talk about a new dependency in an issue first. There is only one today.
- Never commit secrets, databases or real client data. Use made-up clients in tests and screenshots.

## Security Problems

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Code of Conduct

Be respectful, constructive, and collaborative. The full text is in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Thank you for helping improve MorningDesk!
