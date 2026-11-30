# Contributing

Fork the repository and create a topic branch. Keep changes focused, preserve existing settings migrations, and open a pull request against `main`. The maintainer can commit directly to `main`.

Run `npm ci`, `npm run lint`, `npm test`, and `npm run build:extension`. Use local HTTP fixtures for transfer tests. When changing desktop or native messaging behavior, test the packaged app on the affected operating system and report the result. In a UI pull request, include a screenshot using test data.

Never include signed download URLs, cookies, local profiles, credentials, or build artifacts in a contribution. Use the security reporting process for vulnerability details.
