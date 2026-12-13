# Contributing to My AI Hub

1. Start a feature branch from `main`, such as `feature/export-preview` or `fix/launcher-lock`.
2. Keep the change reviewable and open a pull request targeting `main`. Describe behavior changes, dependencies, and verification.
3. Run `npm test` and `npm run build` for frontend changes. For native changes also run the locked Cargo checks and tests listed in the [README](README.md). List any skipped tests and their prerequisites.
4. Keep lockfiles in sync with intentional dependency changes. Discuss updates and new third-party materials in the pull request and document their source and terms.
5. Keep API keys, passwords, tokens, private keys, live credentials, and machine-local configuration out of commits, pull requests, test output, and attachments.
6. Keep user data out of the repository. This includes conversations, profiles, workspace exports, diagnostic dumps, screenshots with identifying information, and real documents. Prefer small synthetic fixtures. For existing opt-in historical tests, use `DABSTEB_PRIVATE_FIXTURE_ROOT` to point to a separate private folder and enable only the intended test. Live tests may contact configured services and should only be run with authorization.
