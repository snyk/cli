import * as path from 'path';

import { createProjectFromFixture } from '../../util/createProject';
import { runSnykCLI } from '../../util/runSnykCLI';
import { RunCommandResult } from '../../util/runCommand';
import {
  USER_JOURNEY_CLI_TIMEOUT_SECS,
  USER_JOURNEY_JEST_TIMEOUT_MS,
} from '../../util/constants';
import { EXIT_CODES } from '../../../../src/cli/exit-codes';

jest.setTimeout(USER_JOURNEY_JEST_TIMEOUT_MS);

const LOG_TAG = '[monitor-user-journey]';

const REMOTE_REPO_URL = 'https://github.com/snyk/cli-monitor-user-journey';

const preProdEnv = {
  ...process.env,
  SNYK_API: process.env.TEST_SNYK_API_DEV,
  SNYK_TOKEN: process.env.TEST_SNYK_TOKEN_DEV,
  SNYK_TIMEOUT_SECS: USER_JOURNEY_CLI_TIMEOUT_SECS,
  INTERNAL_SNYK_CLI_ROLLOUT_DFLY_OS_CLI: 'true',
};

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const ANY_ORG = '[^/\\s]+';
const NOTIFICATIONS_NOTICE =
  'Notifications about newly disclosed issues related to these dependencies will be emailed to you.';
const PROJECT_SEPARATOR =
  '\n\n-------------------------------------------------------\n';

type MonitorRun = RunCommandResult & { projectPath: string };

type MonitorJSONResult = { ok: boolean; org?: string; uri?: string };

const describeIfPreProd = process.env.TEST_SNYK_TOKEN_DEV
  ? describe
  : describe.skip;

describeIfPreProd('snyk monitor with the Open Source rollout flag', () => {
  it('monitors an npm project', async () => {
    const { code, stdout, stderr, projectPath } = await monitorFixture(
      'npm/with-vulnerable-lodash-dep',
    );

    expect(stdout).toMatch(
      monitoredProjectOutput(projectPath, 'with-vulnerable-lodash-dep'),
    );
    expect(stderr).toBe('');
    expect(code).toBe(0);
  });

  it('prints the monitored project as JSON with --json', async () => {
    const { code, stdout, stderr, projectPath } = await monitorFixture(
      'npm/with-vulnerable-lodash-dep',
      '--json',
    );

    const result: MonitorJSONResult = JSON.parse(stdout);
    expect(result).toEqual(
      monitoredProjectJSON(
        result.org,
        projectPath,
        'with-vulnerable-lodash-dep',
      ),
    );
    expect(stderr).toBe('');
    expect(code).toBe(0);
  });

  it('monitors every project with --all-projects', async () => {
    const { code, stdout, stderr, projectPath } = await monitorFixture(
      'npm/all-projects-with-snyk-policies',
      '--all-projects',
    );

    const projectOutputs = stdout.split(PROJECT_SEPARATOR);
    expect(projectOutputs).toHaveLength(3);
    expect(projectOutputs).toEqual(
      expect.arrayContaining(
        ['proj-a', 'proj-b', 'proj-c'].map((projectName) =>
          expect.stringMatching(
            monitoredProjectOutput(projectPath, projectName),
          ),
        ),
      ),
    );
    expect(new Set(snapshotProjectIds(stdout)).size).toBe(3);
    expect(stderr).toBe('');
    expect(code).toBe(0);
  });

  it('prints a JSON result for every project with --all-projects --json', async () => {
    const { code, stdout, stderr, projectPath } = await monitorFixture(
      'npm/all-projects-with-snyk-policies',
      '--all-projects --json',
    );

    const results: MonitorJSONResult[] = JSON.parse(stdout);
    const org = results[0]?.org;
    expect(results).toHaveLength(3);
    expect(results).toEqual(
      expect.arrayContaining(
        ['proj-a', 'proj-b', 'proj-c'].map((projectName) =>
          monitoredProjectJSON(org, projectPath, projectName),
        ),
      ),
    );
    expect(
      new Set(results.flatMap(({ uri }) => snapshotProjectIds(uri))).size,
    ).toBe(3);
    expect(stderr).toBe('');
    expect(code).toBe(0);
  });

  it('keeps monitoring the other projects when a manifest fails with --all-projects --json', async () => {
    const { code, stdout, stderr, projectPath } = await monitorFixture(
      'snyk-test-all-projects-exit-codes/project-with-issues-and-project-with-error',
      '--all-projects --json',
    );

    const brokenManifest = path.join(
      projectPath,
      'project-with-error',
      'package.json',
    );
    const results: MonitorJSONResult[] = JSON.parse(stdout);
    const org = results.find(({ ok }) => ok)?.org;
    expect(results).toHaveLength(2);
    expect(results).toEqual(
      expect.arrayContaining([
        {
          ok: false,
          error: expect.stringContaining(`Failed to read ${brokenManifest}.`),
          path: brokenManifest,
        },
        monitoredProjectJSON(org, projectPath, 'project-with-issues'),
      ]),
    );
    expect(stderr).toBe('');
    expect(code).toBe(EXIT_CODES.ERROR);
  });
});

async function monitorFixture(
  fixtureName: string,
  args = '',
): Promise<MonitorRun> {
  const project = await createProjectFromFixture(fixtureName);
  const command = `monitor ${args} --remote-repo-url=${REMOTE_REPO_URL}`;

  try {
    const result = await runSnykCLI(command, {
      cwd: project.path(),
      env: preProdEnv,
    });
    logRun(`snyk ${command}`, result);
    return { ...result, projectPath: project.path() };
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

function monitoredProjectOutput(
  projectPath: string,
  projectName: string,
): RegExp {
  return new RegExp(
    [
      `^\\nMonitoring ${escapeRegExp(projectPath)} \\(${escapeRegExp(projectName)}\\)\\.\\.\\.`,
      '',
      `Explore this snapshot at ${snapshotUrl(ANY_ORG)}`,
      '',
      `${escapeRegExp(NOTIFICATIONS_NOTICE)}\\n*$`,
    ].join('\\n'),
  );
}

function monitoredProjectJSON(
  org: string | undefined,
  projectPath: string,
  projectName: string,
) {
  const orgPattern = escapeRegExp(org ?? '');
  return {
    ok: true,
    org: expect.stringMatching(/^[\w.-]+$/),
    id: expect.any(String),
    isMonitored: true,
    uri: expect.stringMatching(new RegExp(`^${snapshotUrl(orgPattern)}$`)),
    path: projectPath,
    manageUrl: expect.stringMatching(
      new RegExp(`^https://[^/]+/org/${orgPattern}/manage$`),
    ),
    packageManager: 'npm',
    projectName,
  };
}

function snapshotUrl(orgPattern: string): string {
  return `https://app\\.[^/\\s]+/org/${orgPattern}/project/${UUID}/history/${UUID}`;
}

function snapshotProjectIds(text = ''): string[] {
  return Array.from(
    text.matchAll(new RegExp(`/project/(${UUID})/history/`, 'g')),
    ([, projectId]) => projectId,
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
