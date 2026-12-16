## [1.1308.4](https://github.com/snyk/snyk/compare/v1.1308.3...v1.1308.4) (2026-11-04)

The Snyk CLI is being deployed to different deployment channels, users can select the stability level according to their needs. For details please see [this documentation](https://docs.snyk.io/snyk-cli/releases-and-channels-for-the-snyk-cli)

### Features

* **studio**: Adds secrets-at-commit scanning and installs Copilot hooks as a managed policy hook. ([44ec6fd](https://github.com/snyk/snyk/commit/44ec6fdf792c1e08917b407615f6ddca2c68b07f))

### Bug Fixes

* **all**: Bug fixes for Snyk Language Server used by the Snyk IDE plugins. ([afa40f9](https://github.com/snyk/snyk/commit/afa40f9113a694fd7efef126e6711fbbc095f7e2))
* **studio**: Skips scanning the home directory and filesystem root, explains why scans fail, and fixes Gemini, Cursor, and Codex hook behavior. ([44ec6fd](https://github.com/snyk/snyk/commit/44ec6fdf792c1e08917b407615f6ddca2c68b07f))
* **deps**: Updates dependencies to fix vulnerabilities:
  - Updates `klauspost/compress` to v1.20.2 to address CVE-2026-116591, SNYK-GOLANG-GITHUBCOMKLAUSPOSTCOMPRESSFSE-21755459, and SNYK-GOLANG-GITHUBCOMKLAUSPOSTCOMPRESSHUFF0-21755460, and `go-jose/v4` to v4.1.6 to address SNYK-GOLANG-GITHUBCOMGOJOSEGOJOSEV4-21755478 ([b95d86f](https://github.com/snyk/snyk/commit/b95d86f06453e387e4a17e63f2c69b7911f1796e))
  - Updates `buildkit` to v0.31.2 to address CVE-2026-15788 and CVE-2026-61711 ([a56132e](https://github.com/snyk/snyk/commit/a56132e956caba211ceae4ce1e3cf510b1d42b0e))
  - Updates `golang.org/x/net` to v0.62.0 to address CVE-2026-116587 ([2c02da9](https://github.com/snyk/snyk/commit/2c02da974180c814afdbbb255199574f46125819))
