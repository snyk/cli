# CLI Help files

The Snyk CLI Help files come from the CLI command pages on [docs.snyk.io](https://docs.snyk.io/developer-tools/snyk-cli/commands).
The source of those pages is the [snyk/user-docs-internal](https://github.com/snyk/user-docs-internal) repository
(`docs/developer-tools/snyk-cli/commands/*.mdx`), which is published with Mintlify and promoted to the read-only
[snyk/user-docs](https://github.com/snyk/user-docs) copy.

Make all CLI Help changes in snyk/user-docs-internal: changes made in this repository are overwritten by the next sync.

The pages are synced from snyk/user-docs to this repository every Monday by two GitHub Actions workflows:

- [sync-cli-help-to-user-docs.yml](https://github.com/snyk/cli/actions/workflows/sync-cli-help-to-user-docs.yml), for the files in `help/cli-commands/`
- [sync-cli-readme.yml](https://github.com/snyk/cli/actions/workflows/sync-cli-readme.yml), for the repository `README.md`

Each workflow opens a PR that needs to be approved and merged. You can also run them manually.

If you need to make changes tied to a specific PR, you can make them in this repository first, merge the changes, and
then open a PR with the same changes in snyk/user-docs-internal.

The synced help files are standard Markdown: the workflow removes the front matter and the MDX components from the
source pages.
