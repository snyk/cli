## [1.1309.2](https://github.com/snyk/snyk/compare/v1.1309.1...v1.1309.2) (2026-12-24)

The Snyk CLI is being deployed to different deployment channels, users can select the stability level according to their needs. For details please see [this documentation](https://docs.snyk.io/snyk-cli/releases-and-channels-for-the-snyk-cli)

### Bug Fixes

* **deps**: Updates dependencies to fix vulnerabilities:
  - Updates `tar-fs` to 3.1.4 and 2.1.6 to address CVE-2026-145489 ([55aae0a](https://github.com/snyk/snyk/commit/55aae0a5e1847a3cba46de2538cbf48ce42f69a8))
  - Upgrades Go to 1.27.5 to address CVE-2026-97044, CVE-2026-97047, CVE-2026-97048, CVE-2026-97049, CVE-2026-97050 and CVE-2026-97053 ([9694bf9](https://github.com/snyk/snyk/commit/9694bf932adc2130ad517fee2bec451b82cf343f))
