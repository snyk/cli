import { runSnykCLI } from '../../util/runSnykCLI';
import { FakeServer, fakeServer } from '../../../acceptance/fake-server';
import { createProject } from '../../util/createProject';
import { getAvailableServerPort } from '../../util/getServerPort';

jest.setTimeout(1000 * 60);

describe('monitor with --prune-repeated-subdependencies', () => {
  let server: FakeServer;
  let env: Record<string, string>;

  beforeAll(async () => {
    const port = await getAvailableServerPort(process);
    const baseApi = '/api/v1';
    env = {
      ...process.env,
      SNYK_API: 'http://localhost:' + port + baseApi,
      SNYK_HOST: 'http://localhost:' + port,
      SNYK_TOKEN: '123456789',
      SNYK_DISABLE_ANALYTICS: '1',
    };
    server = fakeServer(baseApi, env.SNYK_TOKEN);
    return new Promise<void>((res) => {
      server.listen(port, res);
    });
  });

  afterEach(() => {
    server.restore();
  });

  afterAll(() => {
    return new Promise<void>((res) => server.close(res));
  });

  it('prunes graph and omits prePruneDepCount on the prune path', async () => {
    const project = await createProject('dev-deps-demo');
    const { code } = await runSnykCLI('monitor -p', {
      env,
      cwd: project.path(),
    });
    expect(code).toEqual(0);

    const monitorRequest = server
      .getRequests()
      .find((request) => /\/monitor\/npm\/graph/.test(request.url));

    expect(monitorRequest).toBeDefined();
    expect(monitorRequest?.body.depGraphJSON).toBeDefined();
    expect(monitorRequest?.body.meta.monitorGraph).toBe(true);
    expect(monitorRequest?.body.meta.prePruneDepCount).toBeUndefined();
  });
});
