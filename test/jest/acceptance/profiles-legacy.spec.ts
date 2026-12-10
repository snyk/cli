import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fakeServer, getFirstIPv4Address } from '../../acceptance/fake-server';
import { createProjectFromFixture } from '../util/createProject';
import { getFixturePath } from '../util/getFixturePath';
import { runSnykCLI } from '../util/runSnykCLI';
import { getAvailableServerPort } from '../util/getServerPort';

jest.setTimeout(1000 * 120);

type FakeServer = ReturnType<typeof fakeServer>;

/**
 * User journey: a person selects a profile for a command that runs in the legacy CLI process. The process must use
 * the profile's file, and never read or write the default file. The default profile and the `work` profile talk to
 * different fake servers, so the tests can tell which profile a request belongs to.
 */
describe('profiles in the legacy CLI', () => {
  const defaultToken = '11111111-1111-4111-8111-111111111111';
  const workToken = '22222222-2222-4222-8222-222222222222';
  const defaultOrg = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const workOrg = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  // the organization the fake server returns for a profile without one
  const fakeServerOrg = '55555555-5555-5555-5555-555555555555';
  // the legacy CLI sends its requests to <endpoint>/v1
  const legacyBasePath = '/v1';

  let defaultServer: FakeServer;
  let workServer: FakeServer;
  let defaultEndpoint: string;
  let workEndpoint: string;
  let home: string;
  let defaultFile: string;
  let profileDir: string;
  let workFile: string;

  const writeJson = (file: string, content: Record<string, string>) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(content));
  };
  const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

  const runCli = (
    command: string,
    options: { cwd?: string; env?: Record<string, string> } = {},
  ) =>
    runSnykCLI(command, {
      cwd: options.cwd,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([name]) =>
              !/^(snyk_|internal_|test_snyk|xdg_config_home$)/i.test(name),
          ),
        ),
        HOME: home,
        USERPROFILE: home,
        SNYK_DISABLE_ANALYTICS: '1',
        SNYK_HTTP_PROTOCOL_UPGRADE: '0',
        SNYK_CONFIG_PROFILE_DIR: profileDir,
        ...options.env,
      },
    });

  const legacyRequests = (server: FakeServer) =>
    server
      .getRequests()
      .filter((request) => request.url.startsWith(legacyBasePath + '/'));

  const requestsNamingTheDefaultOrg = (server: FakeServer) =>
    server
      .getRequests()
      .filter((request) =>
        `${request.url} ${JSON.stringify(request.body)}`.includes(defaultOrg),
      )
      .map((request) => `${request.method} ${request.url}`);

  const requestsWithTheDefaultToken = (server: FakeServer) =>
    server
      .getRequests()
      .filter((request) =>
        `${request.headers.authorization}`.includes(defaultToken),
      )
      .map((request) => `${request.method} ${request.url}`);

  beforeAll(async () => {
    const defaultPort = await getAvailableServerPort(process);
    defaultServer = fakeServer(legacyBasePath, defaultToken);
    await defaultServer.listenPromise(defaultPort);

    const workPort = await getAvailableServerPort(process);
    workServer = fakeServer(legacyBasePath, workToken);
    await workServer.listenPromise(workPort);

    const host = getFirstIPv4Address();
    defaultEndpoint = `http://${host}:${defaultPort}`;
    workEndpoint = `http://${host}:${workPort}`;
  });

  afterAll(async () => {
    await Promise.all([
      defaultServer.closePromise(),
      workServer.closePromise(),
    ]);
  });

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'snyk-profiles-legacy-'));
    defaultFile = path.join(home, '.config', 'configstore', 'snyk.json');
    profileDir = path.join(home, 'profiles');
    workFile = path.join(profileDir, 'work.json');
    writeJson(defaultFile, {
      api: defaultToken,
      endpoint: defaultEndpoint,
      org: defaultOrg,
    });
    writeJson(workFile, { api: workToken, endpoint: workEndpoint });
    defaultServer.restore();
    workServer.restore();
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('monitor does not use the organization of the default file', async () => {
    const project = await createProjectFromFixture('npm/no-dependencies');

    const result = await runCli('monitor --config-profile=work', {
      cwd: project.path(),
    });

    expect(result.code).toEqual(0);
    expect(
      legacyRequests(workServer).some((request) =>
        request.url.includes('/monitor/'),
      ),
    ).toBe(true);
    expect(requestsNamingTheDefaultOrg(workServer)).toEqual([]);
    expect(legacyRequests(defaultServer)).toEqual([]);
  });

  it('test with "--config-profile work" scans the project and not a path named "work"', async () => {
    const project = await createProjectFromFixture('npm/no-dependencies');

    const result = await runCli('test --config-profile work', {
      cwd: project.path(),
    });

    expect(result.code).toEqual(0);
    expect(result.stdout).toMatch(/Project path:\s+\S*no-dependencies/);
    expect(result.stdout).not.toMatch(/Project path:\s+work/);
    expect(legacyRequests(defaultServer)).toEqual([]);
  });

  it.each([
    ['with an API token', { api: workToken }],
    ['without an API token', {}],
  ])(
    'the Go CLI that the legacy CLI starts for a uv project uses the profile %s',
    async (_, credentials) => {
      writeJson(workFile, { ...credentials, endpoint: workEndpoint });
      const convertResponse = JSON.parse(
        fs.readFileSync(
          path.join(
            getFixturePath('sbom'),
            'sbom-convert-response-uv-monitor.json',
          ),
          'utf8',
        ),
      );
      for (const server of [defaultServer, workServer]) {
        server.setFeatureFlag('enableUvCLI', true);
        for (const org of [defaultOrg, fakeServerOrg]) {
          server.setEndpointResponse(
            `/hidden/orgs/${org}/sboms/convert`,
            convertResponse,
          );
        }
      }
      const project = await createProjectFromFixture('uv-project');

      const result = await runCli(
        'monitor --file=uv.lock --config-profile=work',
        {
          cwd: project.path(),
        },
      );

      expect(result.code).toEqual(0);
      expect(
        workServer
          .getRequests()
          .some((request) => request.url.includes('/sboms/convert')),
      ).toBe(true);
      // the nested Go CLI sends its start-up requests before it selects the profile, which this spec does not cover
      const notAtStartup = (request: string) =>
        !request.includes('/feature_flags/evaluation');
      expect(
        requestsNamingTheDefaultOrg(workServer).filter(notAtStartup),
      ).toEqual([]);
      expect(
        requestsWithTheDefaultToken(workServer).filter(notAtStartup),
      ).toEqual([]);
      expect(
        defaultServer
          .getRequests()
          .filter((request) => request.url.includes('/sboms/convert')),
      ).toEqual([]);
    },
  );

  describe.each([
    ['an API token', `auth ${workToken}`, {}],
    ['an unknown auth type', `auth --auth-type=unknown ${workToken}`, {}],
    [
      'an IDE integration',
      `auth ${workToken}`,
      { SNYK_INTEGRATION_NAME: 'VS_CODE', SNYK_INTEGRATION_VERSION: '1.0.0' },
    ],
  ])('legacy login with %s', (_, command, env) => {
    it('stores the token in the profile file and leaves the default file as it was', async () => {
      writeJson(workFile, { endpoint: workEndpoint });
      const defaultBefore = fs.readFileSync(defaultFile);

      const result = await runCli(`${command} --config-profile=work`, { env });

      expect(result.code).toEqual(0);
      expect(readJson(workFile)).toEqual({
        api: workToken,
        endpoint: workEndpoint,
      });
      expect(fs.readFileSync(defaultFile).equals(defaultBefore)).toBe(true);
    });
  });

  it('a Go command authenticates with the token that the legacy login stored in the profile file', async () => {
    writeJson(workFile, { endpoint: workEndpoint });

    const login = await runCli(`auth ${workToken} --config-profile=work`);
    const requestsBeforeWhoami = workServer.getRequests().length;
    const whoami = await runCli('whoami --experimental --config-profile=work');

    expect(login.code).toEqual(0);
    expect(whoami.code).toEqual(0);
    const whoamiAuthorizations = workServer
      .getRequests()
      .slice(requestsBeforeWhoami)
      .filter((request) => request.url.startsWith('/rest/self'))
      .map((request) => request.headers.authorization);
    expect(whoamiAuthorizations.length).toBeGreaterThan(0);
    for (const authorization of whoamiAuthorizations) {
      expect(authorization).toEqual(`token ${workToken}`);
    }
    expect(requestsWithTheDefaultToken(workServer)).toEqual([]);
  });

  it.each([
    ['test', {}],
    ['monitor', {}],
    ['iac test', {}],
    [`auth ${workToken}`, {}],
    [`auth --auth-type=unknown ${workToken}`, {}],
    [
      `auth ${workToken}`,
      { SNYK_INTEGRATION_NAME: 'VS_CODE', SNYK_INTEGRATION_VERSION: '1.0.0' },
    ],
  ])(
    '"%s" with a corrupt profile file fails before the legacy CLI runs (env %j)',
    async (command, env) => {
      fs.writeFileSync(workFile, '{not json');
      const defaultBefore = fs.readFileSync(defaultFile);

      const result = await runCli(`${command} --config-profile=work`, { env });

      expect(result.code).toEqual(2);
      expect(result.stdout).toContain('SNYK-CLI-0035');
      expect(fs.readFileSync(workFile, 'utf8')).toEqual('{not json');
      expect(fs.readFileSync(defaultFile).equals(defaultBefore)).toBe(true);
      expect(workServer.getRequests()).toEqual([]);
      expect(legacyRequests(defaultServer)).toEqual([]);
    },
  );

  it('config set writes the profile file and leaves the default file as it was', async () => {
    const defaultBefore = fs.readFileSync(defaultFile);

    const result = await runCli(
      `config set org=${workOrg} --config-profile=work`,
    );

    expect(result.code).toEqual(0);
    expect(readJson(workFile)).toEqual({
      api: workToken,
      endpoint: workEndpoint,
      org: workOrg,
    });
    expect(fs.readFileSync(defaultFile).equals(defaultBefore)).toBe(true);
  });

  it('config get with "--config-profile work" reads the profile file', async () => {
    writeJson(workFile, {
      api: workToken,
      endpoint: workEndpoint,
      org: workOrg,
    });

    const org = await runCli('config get org --config-profile work');
    // SNYK_CFG_ORG, which the Go CLI sets from the profile, wins over the file; nothing sets SNYK_CFG_ENDPOINT
    const endpoint = await runCli('config get endpoint --config-profile work');

    expect(org.code).toEqual(0);
    expect(org.stdout.trim()).toEqual(workOrg);
    expect(endpoint.code).toEqual(0);
    expect(endpoint.stdout.trim()).toEqual(workEndpoint);
  });

  it('config get uses the profile that SNYK_CONFIG_PROFILE selects', async () => {
    writeJson(workFile, {
      api: workToken,
      endpoint: workEndpoint,
      org: workOrg,
    });

    const env = { SNYK_CONFIG_PROFILE: 'work' };

    const org = await runCli('config get org', { env });
    const endpoint = await runCli('config get endpoint', { env });

    expect(org.code).toEqual(0);
    expect(org.stdout.trim()).toEqual(workOrg);
    expect(endpoint.code).toEqual(0);
    expect(endpoint.stdout.trim()).toEqual(workEndpoint);
  });

  it('without a profile the legacy CLI uses the default file, even when the parent process names another file', async () => {
    writeJson(defaultFile, { endpoint: defaultEndpoint });
    const otherFile = path.join(home, 'other.json');

    const result = await runCli(`auth ${defaultToken}`, {
      env: { SNYK_INTERNAL_CONFIG_FILE: otherFile },
    });

    expect(result.code).toEqual(0);
    expect(readJson(defaultFile)).toEqual({
      api: defaultToken,
      endpoint: defaultEndpoint,
    });
    expect(fs.existsSync(otherFile)).toBe(false);
  });
});
