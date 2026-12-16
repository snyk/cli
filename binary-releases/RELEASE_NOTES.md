## [1.1309.1](https://github.com/snyk/snyk/compare/v1.1309.0...v1.1309.1) (2026-12-07)

The Snyk CLI is being deployed to different deployment channels, users can select the stability level according to their needs. For details please see [this documentation](https://docs.snyk.io/snyk-cli/releases-and-channels-for-the-snyk-cli)

### Bug Fixes

* **deps**: Updates dependencies to fix vulnerabilities:
  - Updates `@sentry/node` to 7.120.4 in the `snyk` npm package to remove the vulnerable `cookie` dependency and address CVE-2024-47764 ([32931c1](https://github.com/snyk/snyk/commit/32931c17e527cd65ddcf4778d8fa62abde2f6c59))
  - Updates `goproxy` to 1.9.4 to address CVE-2026-133185 ([9cd7c2b](https://github.com/snyk/snyk/commit/9cd7c2b7b12531c68c66ef95006918a7f936d21d))
  - Updates `cross-spawn` to 7.1.2 and 6.0.10 to address CVE-2026-137197, CVE-2026-137198, and CVE-2026-137199 ([c7ada89](https://github.com/snyk/snyk/commit/c7ada898a15d8e7f6a9912c2b6a05873d1cbac25))
  - Updates `tar` to 8.0.2 to address CVE-2026-140118, CVE-2026-140229, CVE-2026-140239, and CVE-2026-140250 ([4a47c49](https://github.com/snyk/snyk/commit/4a47c49b8843b2f4f0ee1df55b450c3abb99f281))
