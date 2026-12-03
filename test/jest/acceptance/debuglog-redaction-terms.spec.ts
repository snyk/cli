import { fakeServer } from '../../acceptance/fake-server';
import { createProjectFromWorkspace } from '../util/createProject';
import { getAvailableServerPort } from '../util/getServerPort';
import { runSnykCLI } from '../util/runSnykCLI';

jest.setTimeout(1000 * 60);

describe('debug log redaction terms', () => {
  let server;
  let env: Record<string, string>;

  beforeAll(async () => {
    const port = await getAvailableServerPort(process);
    const baseApi = '/api/v1';
    env = {
      ...(process.env as Record<string, string>),
      SNYK_API: 'http://localhost:' + port + baseApi,
      SNYK_HOST: 'http://localhost:' + port,
      SNYK_TOKEN: '123456789',
      SNYK_DISABLE_ANALYTICS: '1',
    };
    server = fakeServer(baseApi, env.SNYK_TOKEN);
    await new Promise<void>((resolve) => server.listen(port, resolve));
  });

  afterEach(() => {
    server.restore();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const monitorWithDebugLog = async (args = '', extraEnv = {}) => {
    const project = await createProjectFromWorkspace('fail-on/no-vulns');
    const { stderr } = await runSnykCLI(`monitor -d ${args}`, {
      cwd: project.path(),
      env: { ...env, ...extraEnv },
    });
    return stderr;
  };

  it('keeps ordinary text from an environment variable readable', async () => {
    const stderr = await monitorWithDebugLog('', {
      CI_BUILD_NOTE: 'Content-Type: application/json; charset=utf-8',
    });

    expect(stderr).toMatch(/Content-Type:\[[^\]]*charset=utf-8\]/);
    expect(stderr).not.toMatch(/\*\*\*\[[^\]]*charset=/);
  });

  it('keeps header text from an environment variable named like headers readable', async () => {
    const stderr = await monitorWithDebugLog('', {
      CI_HEADERS:
        'Content-Type: application/json; charset=utf-8 Cache-Control: private, no-cache Accept: */*',
    });

    expect(stderr).toMatch(/Content-Type:\[[^\]]*charset=utf-8\]/);
    expect(stderr).not.toMatch(/\*\*\*\[[^\]]*charset=/);
  });

  it('masks a secret held in a credential environment variable', async () => {
    const secret = 'abcsecretvalue42';

    const stderr = await monitorWithDebugLog('', {
      MY_API_TOKEN: secret,
      NO_PROXY: `localhost,${secret}`,
    });

    expect(stderr).toMatch(/NO_PROXY = localhost,.*\*\*\*/);
    expect(stderr).not.toContain(secret);
  });

  it('shows the values of non-secret flags but masks unknown flag values', async () => {
    const stderr = await monitorWithDebugLog(
      '--target-reference=my-feature-branch --command=python3 --some-unknown-flag=hidden-value-123',
    );

    expect(stderr).toContain('--target-reference=my-feature-branch');
    expect(stderr).toContain('--command=python3');
    expect(stderr).toContain('--some-unknown-flag=***');
    expect(stderr).not.toContain('hidden-value-123');
  });
});
