# Rules for agents

- **Releases:** pushing a `v*` tag publishes to npm at once, and a published version can never be reused. Create a tag only when the owner asks for a release, with the same version in `package.json` and an entry in `CHANGELOG.md`.
- **Reminder text:** `README.md` quotes the exact message. When it changes in `index.ts`, update the quote in the same commit.
