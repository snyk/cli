# COS target

## Usage

`snyk cos target [<COMMAND>] [<OPTIONS>]`

## Description

The `snyk cos target` command creates, inspects, and exports targets. Targets represent the applications you want to scan.

For a list of related commands, visit the Snyk COS help, `snyk cos --help`.

## Commands

- `snyk cos target create`, `snyk cos target create --help`: create a target from a configuration file
- `snyk cos target update`, `snyk cos target update --help`: update a target from a configuration file
- `snyk cos target list`, `snyk cos target list --help`: list all targets
- `snyk cos target get`, `snyk cos target get --help`: show the details of a target
- `snyk cos target delete`, `snyk cos target delete --help`: delete a target
- `snyk cos target dump`, `snyk cos target dump --help`: export a target as YAML

For a sample configuration file to use with `snyk cos target create`, visit COS target template

## Configure the Snyk CLI

You can use environment variables to configure the Snyk CLI and set variables to connect to the Snyk API. For more information, visit [Configure the Snyk CLI](https://docs.snyk.io/developer-tools/snyk-cli/configure-the-snyk-cli).

## Debug

Use the `-d` option to output the debug logs.
