import { createProjectFromFixture } from '../../util/createProject';
import { runSnykCLI } from '../../util/runSnykCLI';
import { RunCommandResult } from '../../util/runCommand';
import {
  USER_JOURNEY_CLI_TIMEOUT_SECS,
  USER_JOURNEY_JEST_TIMEOUT_MS,
} from '../../util/constants';
import { EXIT_CODES } from '../../../../src/cli/exit-codes';

jest.setTimeout(USER_JOURNEY_JEST_TIMEOUT_MS);

const LOG_TAG = '[test-user-journey]';

const REMOTE_REPO_URL = 'https://github.com/snyk/cli-test-user-journey';

const preProdEnv = {
  ...process.env,
  SNYK_API: process.env.TEST_SNYK_API_DEV,
  SNYK_TOKEN: process.env.TEST_SNYK_TOKEN_DEV,
  SNYK_TIMEOUT_SECS: USER_JOURNEY_CLI_TIMEOUT_SECS,
  INTERNAL_SNYK_CLI_ROLLOUT_DFLY_OS_CLI: 'true',
};

const describeIfPreProd = process.env.TEST_SNYK_TOKEN_DEV
  ? describe
  : describe.skip;

describeIfPreProd('snyk test with the Open Source rollout flag', () => {
  it('reports the vulnerabilities of an npm project', async () => {
    const { code, stdout, stderr } = await testFixture(
      'npm/with-vulnerable-lodash-dep',
    );

    expect(stderr).toBe('');
    expect(stdout).toContain('Test Summary');
    expect(stdout).toContain('Issues to fix by upgrading');
    expect(code).toBe(EXIT_CODES.VULNS_FOUND);
  });

  it('prints the vulnerabilities as JSON with --json', async () => {
    const { code, stdout, stderr } = await testFixture(
      'npm/with-vulnerable-lodash-dep',
      '--json',
    );

    expect(stderr).toBe('');
    expect(stdout).not.toBe('');

    const jsonOutput = JSON.parse(stdout);

    expect(jsonOutput.dependencyCount).toBeGreaterThan(0);
    expect(jsonOutput.vulnerabilities).toBeInstanceOf(Array);
    expect(jsonOutput.vulnerabilities.length).toBeGreaterThanOrEqual(1);
    expect(
      Object.keys(jsonOutput.remediation.upgrade).length,
    ).toBeGreaterThanOrEqual(1);

    const vuln = jsonOutput.vulnerabilities[0];
    expect(vuln).toHaveProperty('id');
    expect(vuln).toHaveProperty('title');
    expect(vuln).toHaveProperty('severity');

    expect(code).toBe(EXIT_CODES.VULNS_FOUND);
  });
});

async function testFixture(
  fixtureName: string,
  args = '',
): Promise<RunCommandResult> {
  const project = await createProjectFromFixture(fixtureName);
  const command = `test ${args} --remote-repo-url=${REMOTE_REPO_URL}`;

  try {
    const result = await runSnykCLI(command, {
      cwd: project.path(),
      env: preProdEnv,
    });
    logRun(`snyk ${command}`, result);
    return result;
  } finally {
    await project.remove();
  }
}

function logRun(command: string, { code, stdout, stderr }: RunCommandResult) {
  console.log(`${LOG_TAG} ${command}`);
  console.log(`${LOG_TAG} exit code: ${code}`);
  console.log(`${LOG_TAG} stdout:\n${stdout}`);
  console.log(`${LOG_TAG} stderr:\n${stderr}`);
}
