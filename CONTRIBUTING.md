# Contributing

> This guide is for internal Snyk contributors with write access to this repository.

## Prerequisites

To install the required development dependencies in homebrew-based environments, execute the following script from the
root directory.
The only additional prerequisite is having [homebrew](https://brew.sh/) installed.

```sh
./scripts/install-dev-dependencies.sh
```

## Setting up

Clone this repository with git.

```sh
git clone git@github.com/snyk/cli.git
cd cli
```

You will now be on our `main` branch. You should never commit to this branch, but you should keep it up-to-date to
ensure you have the latest changes.

```sh
git fetch
git pull --ff-only
```

If you encounter vague errors without a clear solution at any point, try starting over by cloning a new copy or cleaning
the project.

```
make clean
```

## Building

To build the project, run the following command in the root of the repository.

```sh
make build
# or
make build-debug
```

Then run `ls binary-releases` to confirm the name of the binary. For instance, if you are on an Apple Silicon Mac, run the CLI using:

```sh
./binary-releases/snyk-macos-arm64 --version
```

### Public vs Private Builds

The CLI supports two build modes:

- **Private build** (default): The full-featured build including proprietary extensions. Requires access to private repositories.
- **Public/OSS build**: Contains only open-source extensions. This is the fallback for external contributors without access to private repos.

The build system auto-detects which mode to use based on your access to the `cliv2-private` module. You can also explicitly set the mode:

```sh
# Force public build
make build BUILD_MODE=public

# Force private build (will fail if you don't have access)
make build BUILD_MODE=private
```

To check which build you have, run:

```sh
./binary-releases/snyk-macos-arm64 --version
# Private: 1.1234.0
# Public:  1.1234.0-oss
```

### Managing Go Dependencies

When updating Go dependencies, run `make tidy` to tidy both the public and private Go modules.

## Debugging the go binary with VSCode

1. Build the cli using `make build-debug`

2. Save the `Installing` path from the build output

3. Open your `.vscode/launch.json` file and add the following under `configurations`

```json
{
  "name": "Attach to Go Process",
  "type": "go",
  "request": "attach",
  "mode": "local",
  "remotePath": "<your Installing path>"
}
```

4. Add your break points

5. Run the cli from your build path. You will see a prompt to attach a Debugger

6. Run "Attach to Go Process" from under your debug tab

## Running tests

You can run tests using standard Jest commands. See: [Jest CLI docs](https://jestjs.io/docs/cli).

```
npx jest --runInBand <path>
```

For closed box tests (like User Journey tests, acceptance tests, ...) you will have to specify the binary under test by
setting the environment variable **TEST_SNYK_COMMAND**.

```
TEST_SNYK_COMMAND=./binary-releases/snyk-macos npx jest --runInBand <path>
```

If you are working on a specific project, you can filter by project.

```
npx jest --runInBand --selectProjects @snyk/protect <path>
```

Debugger configuration is available for VS Code. Open "Run and Debug" and choose "Jest Current File."

Typically, you should not run the full test suite locally. Snyk CLI includes a variety of features which require various
tools and configuration to be installed. Our PR pipeline will take care of most of that. Locally, you should focus on
the tests related to your changes.

## Writing tests

All tests end in `.spec.ts` and use Jest. There are two types of tests:

- `./test/jest/unit` - Unit tests targeting source code (`./src`).
- `./test/jest/acceptance` - Acceptance tests focusing on distributables (`./dist`).

Each test must start from a clean slate to avoid pollution. Do not share state between tests and always perform any
setup within the test itself or in specific before and after hooks.

To avoid hard-wiring tests to your specific implementation, try writing the test first.

### Unit tests

Unit tests enforce the correctness of our source code. Ensure the path to the test mirrors the path to the source.

Unit tests must be fast. They should not test services outside the code itself. Services include filesystems, processes,
and networks.

Avoid using mocks as these can go out of sync and be challenging to maintain; prefer interfaces instead.

If you are mostly testing functions calling other functions, consider writing an acceptance test instead. Otherwise,
your tests will likely mirror the implementation and rely heavily on mocks; making future changes difficult.

Despite the above, `npm run test:unit` currently needs `TEST_SNYK_TOKEN` set to a
[valid API token](https://docs.snyk.io/snyk-api/authentication-for-api). A handful of suites drive command entry points
that validate credentials before doing anything else, so without it they fail with `MissingApiTokenError`. Note that
setting `SNYK_TOKEN` does not work: [`test/setup.js`](./test/setup.js) removes `SNYK_TOKEN` (and `SNYK_API_KEY`) from the
environment when either is set, and separately writes `TEST_SNYK_TOKEN` into the CLI user config so tests run against a
known configuration rather than whatever the developer happens to be authenticated as.

### Acceptance tests

Acceptance tests enforce the correctness of our distribution and are written from the perspective of a user.

Snyk CLI's acceptance tests execute a specific command line as a standalone process, then assert on `stdout`, `stdin`
and the exit code. As an example, see: [`oauth-token.spec.ts`](test/jest/acceptance/oauth-token.spec.ts).

Your tests should never call remote endpoints. Otherwise, our release pipelines will require those services to be
available. To avoid this, we can assume external services are kept compatible. If any of these services cause issues, we
can rely on production monitoring to alert us.

Use [fake-server](./test/acceptance/fake-server.ts) to mock any Snyk API calls. If you are using other endpoints, mock
those too in a similar way.

Place fixtures in `./test/fixtures`. Keep them minimal to reduce maintenance. Use [
`createProject`](./test/jest/util/createProject.ts) to use your fixtures in isolated working directories for your tests.

Before running the tests locally, you will need to:

- Set the `TEST_SNYK_TOKEN` environment variable with
  a [valid API token](https://docs.snyk.io/snyk-api/authentication-for-api).
- Run `make build` to ensure you have binary
- Set `TEST_SNYK_COMMAND` to the path of the built binary for your environment, for example:
  `./binary-releases/snyk-macos`

You can run acceptance tests with:

```
npm run test:acceptance -- --selectProjects coreCli
```

#### Skipping acceptance spec files via CircleCI context

The `TEST_SNYK_IGNORE_LIST` environment variable enables selective exclusion of acceptance test files from CI
execution without modifying repository code. This feature is particularly useful for blocking failures outside
the CLI scope.

##### Configuration

Set the environment variable **`TEST_SNYK_IGNORE_LIST`** to a comma-separated list of **patterns**. Split on commas,
trim each segment, omit empty segments, then merge the rest into Jest's `testPathIgnorePatterns` (same as setting
that option in config; behaviour follows Jest's documentation for ignore patterns).

##### CircleCI Setup

- **Context**: Add the variable to the **`team-cli-workflow-context`** context
- **Variable Name**: `TEST_SNYK_IGNORE_LIST`
- **Value Format**: Pattern text only (e.g., `snyk-code-user-journey\.spec\.ts`) — not
  `TEST_SNYK_IGNORE_LIST=...`
- **Workflow Attachment**: These workflows automatically attach the context to **`acceptance-tests`** jobs,
  making the environment variable available

##### Precedence Rules

1. **`TEST_SNYK_IGNORE_LIST` takes precedence over `TEST_SNYK_DONT_SKIP_ANYTHING`** for matching paths (the file
   is excluded from collection)
2. **`TEST_SNYK_DONT_SKIP_ANYTHING` still applies** to specs that remain in the test run

##### Limitations

`testPathIgnorePatterns` applies to entire files only; it cannot skip individual `it()` blocks within a spec
file.

#### Skipping the embedded runtime check via CircleCI context

The `check embedded runtime (Node.js/OpenSSL)` job reads the Node.js and OpenSSL versions from the built binaries,
fails if the Node.js version differs from `.nvmrc`, and runs `snyk sbom test` on them (high and critical findings
fail). It runs on `main`, `release*` and `*e2e*` branches, and `create deployment artifacts` requires it. The
environment variable **`SKIP_BINARY_COMPOSITION_CHECK`** skips the whole check, for example to release while a
finding has no upstream fix yet.

##### CircleCI Setup

- **Context**: Add the variable to the **`team-cli-workflow-context`** context, the same one used for
  `TEST_SNYK_IGNORE_LIST`. The job has this context in its `context:` list in `.circleci/config.yml`
- **Variable Name**: `SKIP_BINARY_COMPOSITION_CHECK`
- **Value**: exactly `true`. Any other value (`false`, empty, `1`, `yes`, `True`) runs the check as normal
- **Apply**: use "Rerun workflow from failed". The job reads the variable when it starts, and logs a warning
  when it skips
- **Afterwards**: delete the variable. While it is set, the check is off for every release and the job still
  shows green

##### Limitations

The skip covers the Node.js version check and the vulnerability test together. It cannot skip only one of them.

### Smoke Tests

Smoke tests typically don't run on branches unless the branch is specifically prefixed with `smoke/`. They usually run
hourly against the latest published version of the CLI.

If you merge a PR that changes smoke tests, remember that the tests will fail until your changes are deployed.

See [the smoke tests readme](./test/smoke/README.md) for more info

## Code ownership

For current ownership assignments, see: [CODEOWNERS](./.github/CODEOWNERS).

To avoid mixing ownership into a single file, move team-specific logic into separate files. To reduce blockers and save
time, design with ownership in mind.

## Adding dependencies

When adding and upgrading dependencies, ensure the `package-lock.json` results in minimal updates. To do this, you can:

```
npm ci
npm install <your dependency>
```

It's best to avoid adding external dependencies. All dependency changes are reviewed by Hammerhead.

## Adding features in beta

When implementing a feature at first in beta state, consider requiring the `--experimental` flag to be set. This
increases visibility in the state of the feature being used.

## Code formatting

To ensure your changes follow formatting guidelines, you can run the linter.

```
make lint
```

This lints both TypeScript (ESLint) and Go (golangci-lint) code.

To fix various issues automatically, you can install ESLint and Prettier plugins for your IDE or run the following:

```
make format
```

This formats both TypeScript (Prettier + ESLint autofix) and Go (gofmt) code, and also runs `make tidy` to ensure Go modules are tidy.

You will need to fix any remaining issues manually.

## Updating documentation

When making changes, ensure documentation is updated accordingly.

User-facing documentation is [available on GitBook](https://docs.snyk.io/features/snyk-cli).

`snyk help` output must also be [edited on GitBook](https://docs.snyk.io/features/snyk-cli/commands). Changes will
automatically be pulled into Snyk CLI as pull requests.

### CLI help command files (`help/cli-commands`)

The Go CLI reads user-facing command help from markdown files under `help/cli-commands/`. These files are synced from
GitBook into this repository (see the `sync-cli-help-to-user-docs` workflow). At **build** time, the Makefile copies
`help/cli-commands/` into `cliv2/internal/helpdocs/cli-commands/` so the Go embed can read them, then removes the copy
afterward. Go unit tests read `help/cli-commands/` from disk (or use a small in-memory fixture when that directory is
unavailable), so `make -C cliv2 test` does not run that copy step. The embedded filenames decide whether to show legacy
GitBook help or native Cobra help for a given command.

When you add, remove, or rename files in `help/cli-commands/`, no extra manifest step is required. Help routing tests
pick up the changes on the next `make -C cliv2 test`; the shipped binary picks them up on the next `make build`.

To test help routing locally after building:

```sh
./binary-releases/snyk-macos-arm64 help test          # documented command → GitBook help
./binary-releases/snyk-macos-arm64 help agent-scan    # undocumented command → Cobra help
```

Adjust the binary path for your platform (see [Building](#building)).

## Creating a branch

Create a new branch before making any changes. Make sure to give it a descriptive name so that you can find it later.

```sh
git checkout -b type/topic
```

For example:

```sh
git checkout -b docs/contributing
```

### Branch types

You can use these patterns in your branch name to enable additional checks.

| Pattern             | Examples                                          | Description                                                                                                                |
| ------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `chore/*`, `*test*` | `chore/change`, `test/change`, `feat/change+test` | Build and test all artifacts, excluding CLIv2. Same as a [release pipeline](#creating-a-release) without the release step. |
| `smoke/*`           | `smoke/change`                                    | Run [smoke tests](https://github.com/snyk/cli/actions/workflows/smoke-tests.yml) against the latest release.               |
| `*e2e*`             | `chore/feature1_e2e`                              | Run parts of the deployment pipeline to cover end to end tests already on the current branch                               |
| default             | `fix/a-bug`                                       | Build and test your changes.                                                                                               |

For more information, see: [Pull request checks](#pull-request-checks).

## Creating commits

Each commit must provide some benefit on its own without breaking the release pipeline.

For larger changes, break down each step into multiple commits so that it's easy to review in pull requests and git
history.

Commits must follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) structure:

```
type: summary of your changes (please explain the WHAT and not the HOW)

reasoning behind your changes
```

For example:

```
docs: added missing section about contributing guidelines

We often get questions on how to contribute to this repo. What versions to use, what the workflow is, and so on. This change updates our CONTRIBUTING guide to answer those types of questions.
```

### Commit types

The commit type is used to summarize intent and to automate various steps.

| Type       | Description                                     |
| ---------- | ----------------------------------------------- |
| `feat`     | A new user-facing feature.                      |
| `fix`      | A bug fix for an existing feature.              |
| `chore`    | Build, workflow and pipeline changes.           |
| `test`     | Changes to tests for existing features.         |
| `refactor` | Changes which do not affect existing features.  |
| `docs`     | Changes to documentation for existing features. |
| `revert`   | Reverting a previous commit.                    |

### Writing commit messages

When writing your commit message, keep in mind that it will be used to build our user-facing release notes. To ensure
everyone benefits from your changes, please write messages that are clear and concise, even for those unfamiliar with
the code itself.

Focus on the _what_ rather than the _how_. Instead of "Upgraded external-dependency" explain the impact this has on
users: "Improved search accuracy to deliver more relevant results." This way, users can easily see the value of
upgrading to the latest release.

### No breaking changes

Your changes must be backwards compatible and cannot break existing user pipelines.

Don't use `BREAKING CHANGE` or exclamation mark `!` from
the [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).

## Pushing changes

Once you have committed your changes, review them locally, then push them to GitHub.

```
git push
```

Do not hold onto your changes for too long. Commit and push frequently and create a pull request as soon as possible for
backup and visibility.

## Creating pull requests

You can now [create a Draft PR](https://github.com/snyk/cli/compare) on GitHub. Make sure to switch the big green button
to a "Draft Pull Request." Draft PRs allow you to ensure your PR checks pass before asking for a review.

To keep things simple, try to use the most important commit as the PR's title. Provide some context and summarize the
changes in your body.

If your PR becomes too large, consider breaking it up into multiple PRs so that it's easier to explain, review, and
integrate.

## Pull request checks

Your PR checks will run every time you push changes to your branch.

| Name               | Failure action                                                        |
| ------------------ | --------------------------------------------------------------------- |
| `test_and_release` | See: [Test pipeline](#test-pipeline).                                 |
| `Danger`           | Check the comment created on your PR.                                 |
| `license/cla`      | Visit [CLA Assistant](https://cla-assistant.io) to sign or re-run it. |
| Everything else.   | Ask Hammerhead.                                                       |

### Test pipeline

The [test pipeline](https://app.circleci.com/pipelines/github/snyk/cli?filter=mine) is on CircleCI. This is where your
changes are built and tested.

If any checks fail, fix them and force push your changes again. Make sure to review and tidy up your branch so that it
remains easy to follow.

Some tests may "flake," meaning they failed due to some external factor. While we try to fix these tests immediately,
that's not always possible. You can use CircleCI's "Re-run from Failed" option to re-run only that job without needing
to re-run the entire pipeline.

## Review process

Once your checks have passed, you can publish your Draft PR. Code owners will be automatically assigned. Ask each
code owner for a review using relevant channels on Slack. Iterate on feedback.
All pull requests must undergo a thorough review process before being merged. This includes:

1. Code review
2. Testing
3. Documentation review (if applicable)
4. Any necessary feedback or revisions

Pull request reviews of functionality developed in other teams only review the given documentation and test reports.
Manual testing will not be performed by the reviewing team and is the responsibility of the PR author.

For Node projects: Ensure changes in package.json are correctly reflected in package-lock.json.

When adding a new package as a dependency, make sure that the change is necessary. We aim to minimize new
dependencies when possible.

Snyk's content team reviews documentation PRs in GitBook. They will also advise on the best phrasing and
structuring if needed.

## Approval and merging

Once a pull request has been reviewed and all necessary revisions have been made, it is approved for merging into the
main codebase. The code owners perform the merging of the code PR, while the merging of the documentation PR is
done by our content writers.

## Creating a release

Merges will create a [release pipeline](https://app.circleci.com/pipelines/github/snyk/cli?branch=main&filter=all) which
will build and test your changes against a range of target platforms.

Once all tests have passed, you will be given the choice to publish a new release containing your changes.

All releases are minor version bumps. For the latest releases, see: [Releases](https://github.com/snyk/cli/releases).

If you do not want to publish your changes immediately, you can "Cancel Workflow."

If your release pipeline fails at any step, notify Hammerhead.

You may see some "Docker Hub" checks on your merge commit fail. This is normal and safe to ignore.

## Snyk CLI Docker Images

After the `release-npm` job successfully completes, an automated process generates the Docker images for Snyk CLI. These
images are then published to DockerHub under the repository [`snyk/snyk`](https://hub.docker.com/r/snyk/snyk).

## Upgrading the go-application-framework

If you have made changes to the `go-application-framework`, you can run
`go run ./scripts/upgrade-snyk-go-dependencies.go -name=go-application-framework`. This will;

- Fetch the most recent commit from the `main` branch of the framework
- Go get that version of the framework
- Run `make tidy` to ensure the `go.mod` files match the source code in both modules

You can then raise a pr with the relevant changes.

## Upgrading go-lang versions

When upgrading golang, you will need to update the Dockerfile under .circleci, run the _Create Build Image_ job on
GitHub, and update the docker executor that use the `snyklabs/cli-build-private` image in the .circleci/config.yml file, to use
the new image.

## Building the CLI with local dependencies

You can build the CLI using local copies of either Go or TypeScript dependencies.

### Go

Add the following line (updated as required) to the bottom of `cliv2/go.mod`:

```go
replace github.com/snyk/cli-extension-foo => ../../cli-extension-foo
```

where `github.com/snyk/cli-extension-foo` is the name of the dependency and `../../cli-extension-foo` is your local copy of the repo, using a path relative to the `cliv2/go.mod` file.

Then run

```sh
make build
```

to build the CLI, and run it as usual with `./binary-releases/snyk-macos-arm64` (check the contents of `binary-releases/` to confirm the name of the binary, as this varies by platform).

### TypeScript

Find the line in `package.json` referencing the dependency you want to update, e.g. `"snyk-foo": "^1.2.3",` to point to your local copy of the dependency:

```json
"snyk-foo": "file:../snyk-foo",
```

assuming that you have the repo pulled down at `../snyk-foo` relative to the root of the CLI. Then, run:

```sh
npm install
```

to update your `package-lock.json`, and temporarily commit both changes:

```
git add package*.json && git commit -m "temp"
```

Be sure to drop that commit once you are done testing locally.

Then run:

```sh
make clean && make build
```

to build the ClI, and run it as usual with `./binary-releases/snyk-macos-arm64` (check the contents of `binary-releases/` to confirm the name of the binary, as this varies by platform).

---

Questions? Ask Team CLI 🔨
