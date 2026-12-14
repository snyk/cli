import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fakeServer, FakeServer } from '../../../acceptance/fake-server';
import { isWindowsOperatingSystem } from '../../../utils';
import {
  createProject,
  createProjectFromWorkspace,
} from '../../util/createProject';
import { getAvailableServerPort } from '../../util/getServerPort';
import { runSnykCLI } from '../../util/runSnykCLI';

jest.setTimeout(1000 * 60 * 2);

const describeUnix = isWindowsOperatingSystem() ? describe.skip : describe;

const USER_PROXY = 'http://user-proxy.invalid:3128';
const MARKER = 'SNYK_EE4268_MARKER=visible-to-build-tool';

describeUnix('`snyk test` passes SNYK_* variables to build tools', () => {
  let server: FakeServer;
  let baseEnv: Record<string, string | undefined>;
  let fakeBinDir: string;
  let dumpDir: string;

  const fakeTool = (name: string, body: string) => {
    const file = path.join(fakeBinDir, name);
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };

  const dumps = (prefix: string): string[][] =>
    fs
      .readdirSync(dumpDir)
      .filter((f) => f.startsWith(prefix))
      .map((f) =>
        fs
          .readFileSync(path.join(dumpDir, f), 'utf8')
          .split('\n')
          .filter(
            (line) =>
              line.startsWith('SNYK_') || line.startsWith('HTTPS_PROXY='),
          ),
      );

  const expectedVisible = [
    MARKER,
    'SNYK_DISABLE_ANALYTICS=1',
    `HTTPS_PROXY=${USER_PROXY}`,
  ];

  beforeAll(async () => {
    const port = await getAvailableServerPort(process);
    const baseApi = '/v1';
    const apiBase = 'http://localhost:' + port;
    baseEnv = {
      ...process.env,
      SNYK_API: apiBase + baseApi,
      SNYK_HOST: apiBase,
      SNYK_TOKEN: '123456789',
      SNYK_DISABLE_ANALYTICS: '1',
      SNYK_EE4268_MARKER: 'visible-to-build-tool',
      HTTPS_PROXY: USER_PROXY,
      HTTP_PROXY: USER_PROXY,
      NO_PROXY: 'localhost,127.0.0.1',
    };
    server = fakeServer(baseApi, baseEnv.SNYK_TOKEN as string);
    await server.listenPromise(port);
  });

  beforeEach(() => {
    fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snyk-fake-bin-'));
    dumpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snyk-env-dump-'));
    const dump = `env > "${dumpDir}/$TOOL-$1-$$.env"`;
    fakeTool('mvn', `TOOL=mvn\n${dump}\nexit 1`);
    fakeTool(
      'uv',
      `TOOL=uv\n${dump}\nif [ "$1" = "--version" ]; then echo "uv 0.9.30"; exit 0; fi\nexit 1`,
    );
  });

  afterEach(() => {
    server.restore();
    fs.rmSync(fakeBinDir, { recursive: true, force: true });
    fs.rmSync(dumpDir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await server.closePromise();
  });

  const cliEnv = (keepValue: string | undefined) => {
    const env: Record<string, string | undefined> = {
      ...baseEnv,
      PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH}`,
    };
    if (keepValue !== undefined) {
      env.SNYK_INTERNAL_KEEP_SNYK_ENV = keepValue;
    }
    return env;
  };

  describe.each([
    ['not set by the user', undefined],
    ['set to 0 by the user', '0'],
  ])('when SNYK_INTERNAL_KEEP_SNYK_ENV is %s', (_, keepValue) => {
    it('lets mvn, started by the legacy plugins, read SNYK_* and the proxy settings', async () => {
      const project = await createProjectFromWorkspace('maven-app');

      await runSnykCLI('test', { cwd: project.path(), env: cliEnv(keepValue) });

      const mvnEnvs = dumps('mvn-');
      expect(mvnEnvs.length).toBeGreaterThan(0);
      for (const env of mvnEnvs) {
        expect(env).toEqual(expect.arrayContaining(expectedVisible));
      }
    });

    it('lets uv, started by the Go dep-graph extension, read SNYK_* and the proxy settings', async () => {
      server.setFeatureFlag('enableUvCLI', true);
      const project = await createProject('uv-acceptance');

      await runSnykCLI('test --json', {
        cwd: project.path(),
        env: { ...cliEnv(keepValue), XDG_CONFIG_HOME: project.path() },
      });

      const exportEnvs = dumps('uv-export-');
      expect(exportEnvs.length).toBeGreaterThan(0);
      for (const env of exportEnvs) {
        expect(env).toEqual(expect.arrayContaining(expectedVisible));
      }
    });
  });
});
