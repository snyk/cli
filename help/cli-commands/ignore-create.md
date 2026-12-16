# Ignore create

## Usage and description

`snyk ignore create --finding-id=<FINDING_ID> --ignore-type=<not-vulnerable|wont-fix|temporary-ignore> --reason=<REASON> --expiration=<YYYY-MM-DD|never> [--org=<ORG_ID>] [--remote-repo-url=<URL>] [OPTIONS]`

The `snyk ignore create` command creates an ignore for a Snyk Code finding or a Snyk Open Source issue. Snyk stores the ignore and applies it consistently across the CLI, IDE, and other integrations on the next test.

A Snyk Open Source ignore applies to every branch and every Project of the repository.

To ignore Snyk IaC issues, use the [`snyk ignore`](ignore.md) command without the `create` subcommand.

Creating ignores from the command line is an Early Access feature. For Snyk Code, it is part of the Ignore Approval Workflow and applies to `snyk code test` runs from the CLI and IDE. It does not apply to SCM (stateful) tests run through the Import API, and it does not support CLI Upload projects.

For Snyk Open Source, if your Organization has the Ignore Approval Workflow turned on for Snyk Open Source, the command creates an ignore request that applies after it is approved. Otherwise, the ignore applies on the next test.

## Prerequisites

Complete the following before you create an ignore:

- Install Snyk CLI v1.1297.1 or later. Visit [Install or update the Snyk CLI](https://docs.snyk.io/developer-tools/snyk-cli/install-the-snyk-cli).
- Enable Consistent Ignores for Snyk Code for your Group or Organization. Visit [Consistent Ignores for Snyk Code](https://docs.snyk.io/scan-fix-and-prevent/fix/prioritize-issues-for-fixing/ignore-issues/consistent-ignores-for-snyk-code).
- For Snyk Open Source, ensure that Open Source consistent ignores are enabled for your Organization. Otherwise, the command fails with a `Forbidden` error.
- For Snyk Open Source, import the repository into a Snyk Project in the Organization that holds the ignore, and ensure that the issue is a finding in that repository. Otherwise, the command fails because Snyk cannot find the repository or the issue.
- Set the Organization that holds the ignores. Visit [How to select the Organization to use in the CLI](https://docs.snyk.io/developer-tools/snyk-cli/scan-and-maintain-projects-using-the-cli/how-to-select-the-organization-to-use-in-the-cli).
- Commit and push your code to the remote repository so that reviewers can locate the finding.

This command identifies a finding by its finding identifier. To obtain it, run `snyk code test --json` and locate `runs.results[n].fingerprints.snyk/assets/finding/v1` in the output. Visit [Consistent Ignores for Snyk Code CLI](https://docs.snyk.io/scan-fix-and-prevent/fix/prioritize-issues-for-fixing/ignore-issues/consistent-ignores-for-snyk-code/snyk-cli#access-the-finding-identifier-in-json-and-sarif-output).

## Interactive and non-interactive modes

By default, `snyk ignore create` runs interactively and prompts for each value. Run the command without options to use interactive mode.

To run non-interactively, for example in a script or CI/CD pipeline, provide all required options.

## Options

### `--finding-id=<FINDING_ID>`

Finding or issue to ignore. Required. The value is either a Snyk Code finding ID (a UUID) or a Snyk Open Source issue ID (starting with `SNYK-`, `snyk:lic:`, or `npm:`).

Obtain the Snyk Code finding identifier from the JSON output of `snyk code test --json`.

Obtain the Snyk Open Source issue ID from the output of `snyk test`. The output shows the ID of each issue, such as `SNYK-JS-LODASH-567746`, after `Finding ID:` or at the end of the issue link.

### `--ignore-type=<not-vulnerable|wont-fix|temporary-ignore>`

Reason category for the ignore. Required.

### `--reason=<REASON>`

Human-readable justification for the ignore. Required and must not be empty.

### `--expiration=<YYYY-MM-DD|never>`

Expiration date in `YYYY-MM-DD` format, or `never`. Required in non-interactive mode.

### `--org=<ORG_ID>`

Organization that holds the ignore. The value must be a valid Organization ID.

Default: the Organization set in your CLI configuration

### `--remote-repo-url=<URL>`

Repository URL for the finding or issue. Snyk detects this automatically when a .git directory is present. Specify it explicitly when the repository has a different Git URL, or when there is no Git remote. To verify the URL, run `git remote -v`.

For a Snyk Open Source ignore, this URL defines the scope of the ignore: every branch and every Project of the repository.

## Examples for the `snyk ignore create` command

### Create an ignore interactively

```
$ snyk ignore create
```

### Create a Snyk Code ignore non-interactively

```
$ snyk ignore create \
  --finding-id=<FINDING_ID> \
  --ignore-type=wont-fix \
  --reason="Not exploitable in this context" \
  --expiration=2026-12-31 \
  --org=<ORG_ID>
```

### Create a Snyk Open Source ignore non-interactively

```
$ snyk ignore create \
  --finding-id=SNYK-JS-LODASH-567746 \
  --ignore-type=wont-fix \
  --reason="The vulnerable function is never called" \
  --expiration=2027-03-31 \
  --org=<ORG_ID>
```

The command reads the repository URL from the `origin` remote of the Git repository in the current directory. When there is no Git remote, provide the URL with `--remote-repo-url`:

```
$ snyk ignore create \
  --finding-id=SNYK-JS-LODASH-567746 \
  --ignore-type=wont-fix \
  --reason="The vulnerable function is never called" \
  --expiration=2027-03-31 \
  --remote-repo-url=<URL> \
  --org=<ORG_ID>
```
