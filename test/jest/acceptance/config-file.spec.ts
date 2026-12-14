import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fakeServer, getFirstIPv4Address } from '../../acceptance/fake-server';
import { runSnykCLI } from '../util/runSnykCLI';
import { getAvailableServerPort } from '../util/getServerPort';
import { isWindowsOperatingSystem, testIf } from '../../utils';

jest.setTimeout(1000 * 60);

/**
 * User journey: a snyk.json in the working directory, for example one committed to a repository, is read when the
 * configstore directory has none, as it always was. A user who wants a configuration file other than the one in the
 * configstore directory names it with SNYK_CONFIG_FILE.
 */
describe('configuration file', () => {
  const pinnedToken = '33333333-3333-4333-8333-333333333333';
  const repositoryToken = '44444444-4444-4444-8444-444444444444';
  const envToken = '66666666-6666-4666-8666-666666666666';

  let server: ReturnType<typeof fakeServer>;
  let endpoint: string;
  let home: string;
  let workingDir: string;

  const cleanEnvironment = (): Record<string, string | undefined> =>
    Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(snyk_|internal_|test_snyk)/i.test(name),
      ),
    );

  const snyk = (args: string, env: Record<string, string | undefined> = {}) =>
    runSnykCLI(args, {
      cwd: workingDir,
      env: {
        ...cleanEnvironment(),
        HOME: home,
        USERPROFILE: home,
        // keeps the default file inside home when the shell sets XDG_CONFIG_HOME
        XDG_CONFIG_HOME: path.join(home, '.config'),
        SNYK_DISABLE_ANALYTICS: '1',
        // the fake server speaks plain HTTP
        SNYK_HTTP_PROTOCOL_UPGRADE: '0',
        ...env,
      },
    });

  const whoami = (env: Record<string, string | undefined> = {}) =>
    snyk('whoami --experimental', env);

  /** The distinct tokens the server saw on user requests since the last restore. */
  const tokensUsed = (): string[] => [
    ...new Set(
      server
        .getRequests()
        .filter((request) => request.url.startsWith('/rest/self'))
        .map((request) => String(request.headers.authorization)),
    ),
  ];

  const writeConfig = (file: string, token: string) =>
    fs.writeFileSync(file, JSON.stringify({ api: token, endpoint }));

  beforeAll(async () => {
    const port = await getAvailableServerPort(process);
    server = fakeServer('/api/v1', pinnedToken);
    await server.listenPromise(port);
    endpoint = `http://${getFirstIPv4Address()}:${port}`;
  });

  afterAll(async () => {
    await server.closePromise();
  });

  beforeEach(() => {
    // the CLI reports the resolved path of the working directory, for example /private/var instead of /var on macOS
    home = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'snyk-config-file-')),
    );
    workingDir = path.join(home, 'repository');
    fs.mkdirSync(workingDir);
    server.restore();
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  describe('SNYK_CONFIG_FILE', () => {
    it('reads the named file', async () => {
      const pinnedFile = path.join(home, 'elsewhere', 'snyk.json');
      fs.mkdirSync(path.dirname(pinnedFile));
      writeConfig(pinnedFile, pinnedToken);

      const result = await whoami({ SNYK_CONFIG_FILE: pinnedFile });

      expect(result.code).toEqual(0);
      expect(tokensUsed()).toEqual([`token ${pinnedToken}`]);
    });

    it('is the file that legacy config set and config get use', async () => {
      const pinnedFile = path.join(home, 'elsewhere', 'snyk.json');
      fs.mkdirSync(path.dirname(pinnedFile));
      fs.writeFileSync(pinnedFile, '{}');
      const defaultFile = path.join(
        home,
        '.config',
        'configstore',
        'snyk.json',
      );
      const env = { SNYK_CONFIG_FILE: pinnedFile };

      const set = await snyk('config set org=from-pinned-file', env);

      expect(set.code).toEqual(0);
      expect(JSON.parse(fs.readFileSync(pinnedFile, 'utf8'))).toMatchObject({
        org: 'from-pinned-file',
      });
      expect(fs.existsSync(defaultFile)).toBe(false);

      const get = await snyk('config get org', env);

      expect(get.code).toEqual(0);
      expect(get.stdout.trim()).toEqual('from-pinned-file');
    });

    const expectNoRequests = () =>
      expect(
        server
          .getRequests()
          .map((request) => `${request.method} ${request.path}`),
      ).toEqual([]);

    const expectConfigFileInvalid = (
      result: Awaited<ReturnType<typeof whoami>>,
    ) => {
      expect(result.code).toEqual(2);
      expect(result.stdout).toContain('SNYK-CLI-0041');
      expect(result.stderr).toEqual('');
      expectNoRequests();
    };

    it('fails with SNYK-CLI-0041 when the named file cannot be used', async () => {
      const result = await whoami({
        SNYK_API: endpoint,
        SNYK_CONFIG_FILE: 'snyk.json',
      });

      expectConfigFileInvalid(result);
      expect(result.stdout).toContainText(
        'configuration file "snyk.json" is not an absolute path',
      );
    });

    it('sends nothing with --debug when the named file cannot be used', async () => {
      const result = await snyk('whoami --experimental -d', {
        SNYK_API: endpoint,
        SNYK_CONFIG_FILE: 'snyk.json',
      });

      expect(result.code).toEqual(2);
      expect(result.stdout).toContain('SNYK-CLI-0041');
      expectNoRequests();
    });

    it('fails with SNYK-CLI-0041 when the named file is not valid JSON', async () => {
      const pinnedFile = path.join(home, 'snyk.json');
      fs.writeFileSync(pinnedFile, '{');

      const result = await whoami({
        SNYK_API: endpoint,
        SNYK_CONFIG_FILE: pinnedFile,
      });

      expectConfigFileInvalid(result);
      expect(result.stdout).toContainText(
        `${pinnedFile} is not valid JSON: unexpected end of JSON input`,
      );
    });

    testIf(!isWindowsOperatingSystem() && process.getuid?.() !== 0)(
      'reads the named file in a read-only directory',
      async () => {
        const pinnedDir = path.join(home, 'read-only');
        const pinnedFile = path.join(pinnedDir, 'snyk.json');
        fs.mkdirSync(pinnedDir);
        writeConfig(pinnedFile, pinnedToken);
        fs.chmodSync(pinnedDir, 0o500);

        try {
          const result = await whoami({ SNYK_CONFIG_FILE: pinnedFile });

          expect(result.code).toEqual(0);
          expect(tokensUsed()).toEqual([`token ${pinnedToken}`]);
        } finally {
          fs.chmodSync(pinnedDir, 0o700);
        }
      },
    );

    testIf(!isWindowsOperatingSystem() && process.getuid?.() !== 0)(
      'refuses auth with SNYK-CLI-0042 when the named file in a read-only directory cannot be locked',
      async () => {
        const newToken = '55555555-5555-4555-8555-555555555555';
        const pinnedDir = path.join(home, 'read-only');
        const pinnedFile = path.join(pinnedDir, 'snyk.json');
        fs.mkdirSync(pinnedDir);
        writeConfig(pinnedFile, pinnedToken);
        const before = fs.readFileSync(pinnedFile, 'utf8');
        fs.chmodSync(pinnedDir, 0o500);

        try {
          const result = await snyk(`auth ${newToken}`, {
            SNYK_CONFIG_FILE: pinnedFile,
          });

          expect(result.code).toEqual(2);
          expect(result.stdout).toContain('SNYK-CLI-0042');
          expect(result.stdout).toContainText(
            `The login is refused because the credentials cannot be stored: the configuration storage cannot be locked: open ${pinnedFile}.lock: permission denied`,
          );
          expect(fs.readFileSync(pinnedFile, 'utf8')).toEqual(before);
        } finally {
          fs.chmodSync(pinnedDir, 0o700);
        }
      },
    );

    it('fails with SNYK-CLI-0041, not a profile error, when a profile is selected', async () => {
      const result = await whoami({
        SNYK_API: endpoint,
        SNYK_CONFIG_FILE: 'snyk.json',
        SNYK_CONFIG_PROFILE: 'work',
      });

      expect(result.code).toEqual(2);
      expect(result.stdout).toContain('SNYK-CLI-0041');
      expect(result.stderr).toEqual('');
      expect(result.stdout).not.toContain('SNYK-CLI-0036');
      expectNoRequests();
    });
  });

  describe('the default file', () => {
    it('refuses auth with SNYK-CLI-0042 when the home directory is relative', async () => {
      const homeAdvice =
        'Set the HOME environment variable (USERPROFILE on Windows) to an absolute path, then try again.';

      const result = await snyk('auth 55555555-5555-4555-8555-555555555555', {
        SNYK_API: endpoint,
        HOME: 'relative-home',
        USERPROFILE: 'relative-home',
      });

      expect(result.code).toEqual(2);
      expect(result.stdout).toContain('SNYK-CLI-0042');
      expect(result.stdout).toContainText(
        'The login is refused because the credentials cannot be stored',
      );
      const stdoutText = result.stdout.replace(/\s/g, '');
      expect(
        stdoutText.split(homeAdvice.replace(/\s/g, '')).length - 1,
      ).toEqual(1);
    });
  });

  describe('snyk.json in the working directory', () => {
    const workingDirFile = () => path.join(workingDir, 'snyk.json');
    const defaultFile = () =>
      path.join(home, '.config', 'configstore', 'snyk.json');

    const writeDefaultFile = (content: Record<string, string>) => {
      fs.mkdirSync(path.dirname(defaultFile()), { recursive: true });
      fs.writeFileSync(defaultFile(), JSON.stringify(content));
    };

    beforeEach(() => {
      writeConfig(workingDirFile(), repositoryToken);
    });

    it('is read when the default file does not exist', async () => {
      const result = await whoami({ SNYK_API: endpoint });

      expect(result.code).toEqual(0);
      expect(tokensUsed()).toEqual([`token ${repositoryToken}`]);
    });

    it('supplies the endpoint when the default file does not exist', async () => {
      const result = await whoami();

      expect(result.code).toEqual(0);
      expect(tokensUsed()).toEqual([`token ${repositoryToken}`]);
    });

    it('is not reported as ignored when it is read', async () => {
      const result = await snyk('whoami --experimental -d', {
        SNYK_API: endpoint,
      });

      expect(result.code).toEqual(0);
      expect(result.stdout + result.stderr).not.toMatch(/ignored/i);
      expect(result.stdout + result.stderr).not.toContain('SNYK-CLI-0040');
    });

    it('is read by a legacy command when the default file does not exist', async () => {
      fs.writeFileSync(
        path.join(workingDir, 'package.json'),
        JSON.stringify({ name: 'project', version: '1.0.0' }),
      );
      server.setStatusCode(401);

      const result = await snyk('monitor', { SNYK_API: endpoint });

      expect(result.stdout).not.toContain('SNYK-CLI-0040');
      expect(
        server
          .getRequests()
          .map((request) => String(request.headers.authorization)),
      ).toContain(`token ${repositoryToken}`);
    });

    it('loses to the default file', async () => {
      writeDefaultFile({ api: pinnedToken, endpoint });

      const result = await whoami();

      expect(result.code).toEqual(0);
      expect(tokensUsed()).toEqual([`token ${pinnedToken}`]);
    });

    it('is not read when SNYK_CONFIG_FILE names another file', async () => {
      const pinnedFile = path.join(home, 'elsewhere', 'snyk.json');
      fs.mkdirSync(path.dirname(pinnedFile));
      writeConfig(pinnedFile, pinnedToken);

      const result = await whoami({ SNYK_CONFIG_FILE: pinnedFile });

      expect(result.code).toEqual(0);
      expect(tokensUsed()).toEqual([`token ${pinnedToken}`]);
    });

    it('fails with SNYK-CLI-0040 when the default file shadows it and holds no credentials', async () => {
      writeDefaultFile({ org: 'x' });
      server.setStatusCode(401);

      const result = await whoami({ SNYK_API: endpoint });

      expect(result.code).toEqual(2);
      expect(result.stdout).toContain('SNYK-CLI-0040');
      expect(result.stdout).toContainText(workingDirFile());
      expect(result.stdout).not.toContainText('ignored for security reasons');
      expect(tokensUsed()).not.toContain(`token ${repositoryToken}`);
    });

    it('lists SNYK-CLI-0040 in the --debug summary when the default file shadows it', async () => {
      writeDefaultFile({ org: 'x' });
      server.setStatusCode(401);

      const result = await snyk('whoami --experimental -d', {
        SNYK_API: endpoint,
      });

      expect(result.code).toEqual(2);
      expect(result.stderr).toMatch(
        /------------ Summary ------------[\s\S]*\(SNYK-CLI-0040\)/,
      );
    });

    it('is not read when a profile is selected', async () => {
      server.setStatusCode(401);

      const result = await whoami({
        SNYK_API: endpoint,
        SNYK_CONFIG_PROFILE: 'work',
      });

      expect(result.code).toEqual(2);
      expect(result.stdout).not.toContain('SNYK-CLI-0040');
      expect(tokensUsed()).not.toContain(`token ${repositoryToken}`);
    });

    it('does not replace credentials that are set', async () => {
      server.setStatusCode(401);

      const result = await whoami({ SNYK_API: endpoint, SNYK_TOKEN: envToken });

      expect(result.code).toEqual(2);
      expect(result.stdout).toContain('SNYK-0005');
      expect(result.stdout).not.toContain('SNYK-CLI-0040');
      expect(tokensUsed()).toEqual([`token ${envToken}`]);
    });
  });
});
