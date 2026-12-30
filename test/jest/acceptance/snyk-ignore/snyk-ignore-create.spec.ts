import { promises as fs } from 'fs';
import { Request } from 'express';
import { fakeServer } from '../../../acceptance/fake-server';
import { makeTmpDirectory } from '../../../utils';
import { getAvailableServerPort } from '../../util/getServerPort';
import { runCommand } from '../../util/runCommand';
import { runSnykCLIWithArray } from '../../util/runSnykCLI';

jest.setTimeout(60_000);

// `snyk ignore create` is the ignore.create workflow of go-application-framework. It creates a consistent ignore through
// the policies endpoint of the REST API, for a Snyk Code finding ID (a UUID) or for a Snyk Open Source issue ID in the
// repository the CLI runs in. The legacy `snyk ignore --id` writes a .snyk file instead, see snyk-ignore.spec.ts.
describe('snyk ignore create', () => {
  const orgId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const policiesPath = `/rest/orgs/${orgId}/policies`;
  const codeFindingId = '5b3c7a1e-9d2f-4e8a-b6c4-1f0e2d3a4b5c';
  const openSourceIssueId = 'SNYK-JS-LODASH-567746';
  const repoUrl = 'https://github.com/acme/payments-api';
  const reason = 'The vulnerable function is never called';
  const server = fakeServer('/v1', '123456789');
  let env: Record<string, string>;
  let directory: string;

  beforeAll(async () => {
    const port = await getAvailableServerPort(process);
    await server.listenPromise(port);
    env = {
      ...process.env,
      SNYK_API: `http://localhost:${port}/v1`,
      SNYK_HOST: `http://localhost:${port}`,
      SNYK_TOKEN: '123456789',
      SNYK_DISABLE_ANALYTICS: '1',
    };
  });

  beforeEach(async () => {
    directory = await makeTmpDirectory();
  });

  afterEach(async () => {
    server.restore();
    await fs.rm(directory, { recursive: true, force: true });
  });

  afterAll(() => server.closePromise());

  // Makes the test directory a git repository with one commit on the given branch and the given origin remote, as the
  // clone of a user who runs the command.
  async function initGitRepository(branch: string, origin: string) {
    const git = async (...args: string[]) => {
      const result = await runCommand(
        'git',
        [
          '-c',
          'user.name=Snyk Test',
          '-c',
          'user.email=test@snyk.io',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd: directory },
      );
      if (result.code !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
      }
    };
    await git('init', '--quiet');
    await git('checkout', '--quiet', '-b', branch);
    await git('commit', '--quiet', '--allow-empty', '--message', 'initial');
    await git('remote', 'add', 'origin', origin);
  }

  function ignoreCreate(...args: string[]) {
    return runSnykCLIWithArray(
      ['ignore', 'create', `--org=${orgId}`, ...args],
      { cwd: directory, env },
    );
  }

  function policyRequests(): Request[] {
    return server
      .getRequests()
      .filter((request) => request.path === policiesPath);
  }

  it('creates a Snyk Code ignore for a finding ID, in the repository and on the branch of the git clone', async () => {
    await initGitRepository('feature/payments', `${repoUrl}.git`);

    const { code, stdout } = await ignoreCreate(
      `--finding-id=${codeFindingId}`,
      '--ignore-type=wont-fix',
      `--reason=${reason}`,
      '--expiration=2027-03-31',
    );

    expect(code).toBe(0);
    const requests = policyRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('POST');
    expect(requests[0].query).toEqual({ version: '2024-10-15' });
    expect(requests[0].body).toEqual({
      data: {
        type: 'policy',
        meta: { repo_url: `${repoUrl}.git`, branch_name: 'feature/payments' },
        attributes: {
          name: '',
          action_type: 'ignore',
          action: {
            data: {
              ignore_type: 'wont-fix',
              reason,
              expires: '2027-03-31T00:00:00Z',
            },
          },
          conditions_group: {
            logical_operator: 'and',
            conditions: [
              {
                field: 'snyk/asset/finding/v1',
                operator: 'includes',
                value: codeFindingId,
              },
            ],
          },
        },
      },
    });

    expect(stdout).toContain(
      '👉🏼 Ensure the code containing the issue is committed and pushed to remote origin, so approvers can review it.',
    );
    expect(stdout).toContain('Organization:  fake_testing');
    expect(stdout).toContain('Requested by:  test.user@snyk.io');
    expect(stdout).toContain(`Finding ID:    ${codeFindingId}`);
    expect(stdout).toContain(`Repository:    ${repoUrl}.git`);
    expect(stdout).toContain('Expiration:    2027-03-31');
    expect(stdout).toContain('Ignore type:   wont-fix');
    expect(stdout).toContain(`Reason:        ${reason}`);
    expect(stdout).toContain('✅ Your ignore request has been submitted.');
  });

  it('creates an Open Source ignore for a Snyk ID, for the repository of the git clone without its credentials', async () => {
    // built at runtime so that secret scanners do not flag a credential in the source
    const password = 'test-' + 12345;
    await initGitRepository(
      'main',
      `https://user:${password}@github.com/acme/payments-api`,
    );
    // go-application-framework normalises the URL of an Open Source ignore: no credentials, https and a .git suffix
    const sentRepoUrl = `${repoUrl}.git`;

    const { code, stdout, stderr } = await ignoreCreate(
      `--finding-id=${openSourceIssueId}`,
      '--ignore-type=not-vulnerable',
      `--reason=${reason}`,
      '--expiration=never',
    );

    expect(code).toBe(0);
    const requests = policyRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('POST');
    expect(requests[0].query).toEqual({ version: '2024-10-15' });
    // an ignore for every branch of the repository has no meta, and one that never expires has no expires
    expect(requests[0].body).toEqual({
      data: {
        type: 'policy',
        attributes: {
          name: '',
          action_type: 'ignore',
          action: { data: { ignore_type: 'not-vulnerable', reason } },
          conditions_group: {
            logical_operator: 'and',
            conditions: [
              {
                field: 'snyk-id',
                operator: 'includes',
                value: openSourceIssueId,
              },
              {
                field: 'repository-url',
                operator: 'includes',
                value: sentRepoUrl,
              },
            ],
          },
        },
      },
    });

    expect(stdout).toContain(`Finding ID:    ${openSourceIssueId}`);
    expect(stdout).toContain(`Repository:    ${sentRepoUrl}`);
    expect(stdout).toContain('Expiration:    never');
    expect(stdout).toContain('Ignore type:   not-vulnerable');
    expect(stdout).toContain('✅ Your ignore request has been submitted.');
    expect(JSON.stringify(requests[0].body)).not.toContain(password);
    expect(stdout).not.toContain(password);
    expect(stderr).not.toContain(password);
  });

  it('fails for a finding ID that is neither a UUID nor a Snyk ID, and sends nothing', async () => {
    const { code, stdout } = await ignoreCreate(
      '--finding-id=CVE-2021-23337',
      '--ignore-type=wont-fix',
      `--reason=${reason}`,
      '--expiration=never',
      `--remote-repo-url=${repoUrl}`,
    );

    expect(code).toBe(2);
    expect(stdout).toContain('CLI validation failure (SNYK-CLI-0010)');
    expect(stdout).toContainText(
      '--finding-id must be a Snyk Code finding ID (a UUID) or a Snyk Open Source issue ID (starting with SNYK-, snyk:lic: or npm:).',
    );
    expect(policyRequests()).toEqual([]);
  });

  describe('with --interactive=false', () => {
    const flags = {
      'finding-id': openSourceIssueId,
      'ignore-type': 'wont-fix',
      reason,
      expiration: '2027-03-31',
      'remote-repo-url': repoUrl,
    };

    it.each([
      [
        'finding-id',
        'The finding-id is required. Provide it using the --finding-id flag.',
      ],
      [
        'ignore-type',
        'The ignore-type is required cannot be empty. Provide it using the --ignore-type flag. Valid values are: not-vulnerable, wont-fix, temporary-ignore.',
      ],
      [
        'reason',
        'The reason flag is required and cannot be empty. Provide it using the --reason flag.',
      ],
      [
        'expiration',
        "The expiration flag is required and cannot be empty. Provide it using the --expiration flag. The date format is YYYY-MM-DD or 'never' for no expiration.",
      ],
    ])('fails without --%s and sends nothing', async (missingFlag, detail) => {
      const args = Object.entries(flags)
        .filter(([flag]) => flag !== missingFlag)
        .map(([flag, value]) => `--${flag}=${value}`);

      const { code, stdout } = await ignoreCreate(
        ...args,
        '--interactive=false',
      );

      expect(code).toBe(2);
      expect(stdout).toContain('Empty flag option (SNYK-CLI-0003)');
      expect(stdout).toContainText(detail);
      expect(policyRequests()).toEqual([]);
    });
  });

  // Errors of policy-service, as in the "Create via CLI" and "Create via API" pages of the Open Source consistent
  // ignores spec. The error box shows the title, the status and the detail of the API error.
  describe.each([
    {
      when: 'Open Source consistent ignores are off for the org',
      status: 403,
      title: 'Forbidden',
      detail:
        'Open Source consistent ignores are not enabled for this organisation.',
    },
    {
      when: 'Snyk has no repository asset for the repository URL',
      status: 422,
      title: 'Unprocessable Entity',
      detail:
        'No repository asset was found for https://github.com/acme/payments-api in this organization. Check that the repository is imported into a Snyk project in this organization and try again.',
    },
  ])('when $when', ({ status, title, detail }) => {
    it(`shows the ${status} of the API and fails`, async () => {
      server.setEndpointStatusCode(policiesPath, status);
      server.setEndpointHeaders(policiesPath, {
        'Content-Type': 'application/vnd.api+json',
      });
      server.setEndpointResponse(policiesPath, {
        jsonapi: { version: '1.0' },
        errors: [{ status: String(status), title, detail }],
      });

      const { code, stdout } = await ignoreCreate(
        `--finding-id=${openSourceIssueId}`,
        '--ignore-type=wont-fix',
        `--reason=${reason}`,
        '--expiration=2027-03-31',
        `--remote-repo-url=${repoUrl}`,
      );

      expect(code).toBe(2);
      expect(policyRequests()).toHaveLength(1);
      expect(stdout).toContain(`${title} (SNYK-CLI-0000)`);
      expect(stdout).toContainText(detail);
      expect(stdout).toContainText(`Status: ${status} ${title}`);
      expect(stdout).not.toContain('Your ignore request has been submitted.');
    });
  });
});
