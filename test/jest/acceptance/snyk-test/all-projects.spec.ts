import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'fs';
import { mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fakeServer } from '../../../acceptance/fake-server';
import {
  createProjectFromFixture,
  createProjectFromWorkspace,
} from '../../util/createProject';
import { getServerPort } from '../../util/getServerPort';
import { runSnykCLI } from '../../util/runSnykCLI';

jest.setTimeout(1000 * 60);

describe('snyk test --all-projects (mocked server only)', () => {
  let server;
  let env: Record<string, string>;

  beforeAll((done) => {
    const port = getServerPort(process);
    const baseApi = '/api/v1';
    env = {
      ...process.env,
      SNYK_API: 'http://localhost:' + port + baseApi,
      SNYK_HOST: 'http://localhost:' + port,
      SNYK_TOKEN: '123456789',
      SNYK_DISABLE_ANALYTICS: '1',
    };
    server = fakeServer(baseApi, env.SNYK_TOKEN);
    server.listen(port, () => {
      done();
    });
  });

  afterEach(() => {
    jest.resetAllMocks();
    server.restore();
  });

  afterAll((done) => {
    server.close(() => {
      done();
    });
  });

  test('`test yarn-out-of-sync` skips the out of sync project and scans the rest', async () => {
    const project = await createProjectFromWorkspace(
      'yarn-workspace-out-of-sync',
    );

    const { code, stdout, stderr } = await runSnykCLI('test --all-projects', {
      cwd: project.path(),
      env,
    });
    expect(code).toEqual(0);

    expect(stdout).toMatch('Tested 2 projects, no vulnerable paths were found');

    // detected only the workspace packages (apples, tomatoes)
    expect(stdout).toMatch('Package manager:   yarn');
    expect(stdout).toMatch('Project name:      tomatoes');
    expect(stdout).toMatch('Project name:      apples');
    // 4 potential projects discovered: root, apples, tomatoes, deeply_nested
    // 2 fail: root (out of sync) + deeply_nested (not in workspace, missing node_modules)
    expect(stderr).toMatch(
      '✗ 2/4 potential projects failed to get dependencies',
    );
    expect(stderr).toMatch(
      `Dependency snyk@1.320.0 was not found in yarn.lock. Your package.json and yarn.lock are probably out of sync. Please run "yarn install" and try again.`,
    );
  });

  test('`test yarn-out-of-sync` with --fail-fast errors the whole scan', async () => {
    const project = await createProjectFromWorkspace(
      'yarn-workspace-out-of-sync',
    );

    const { code, stdout, stderr } = await runSnykCLI(
      'test --all-projects --fail-fast',
      {
        cwd: project.path(),
        env,
      },
    );
    expect(code).toEqual(2);

    expect(stdout).toContainText('SNYK-CLI-0000');
    // 4 potential projects discovered: root, apples, tomatoes, deeply_nested
    // 2 fail: root (out of sync) + deeply_nested (not in workspace, missing node_modules)
    expect(stderr).toMatch(
      '✗ 2/4 potential projects failed to get dependencies',
    );
    expect(stderr).toMatch(
      `Dependency snyk@1.320.0 was not found in yarn.lock. Your package.json and yarn.lock are probably out of sync. Please run "yarn install" and try again.`,
    );
  });

  test('`test yarn-out-of-sync` with --fail-fast and --json errors the whole scan', async () => {
    const project = await createProjectFromWorkspace(
      'yarn-workspace-out-of-sync',
    );

    const { code, stdout } = await runSnykCLI(
      'test --all-projects --fail-fast --json',
      {
        cwd: project.path(),
        env,
      },
    );
    expect(code).toEqual(2);
    let jsonResponse;
    try {
      jsonResponse = JSON.parse(stdout);
    } catch (error) {
      throw new Error(`test command did not return a valid json: ${error}`);
    }
    expect(jsonResponse?.ok).toBe(false);
    expect(jsonResponse?.error).toMatch(
      `Dependency snyk@1.320.0 was not found in yarn.lock. Your package.json and yarn.lock are probably out of sync. Please run "yarn install" and try again.`,
    );
  });

  test('`test yarn-out-of-sync` --strict-out-of-sync=false scans all the workspace projects', async () => {
    const project = await createProjectFromWorkspace(
      'yarn-workspace-out-of-sync',
    );

    const { code, stdout, stderr } = await runSnykCLI(
      'test --all-projects --strict-out-of-sync=false',
      {
        cwd: project.path(),
        env,
      },
    );

    expect(code).toEqual(0);
    expect(stdout).toMatch('Tested 3 projects, no vulnerable paths were found');

    // detected the workspace root
    expect(stdout).toMatch('Package manager:   yarn');
    expect(stdout).toMatch('Project name:      package.json');
    // workspaces themselves detected too
    expect(stdout).toMatch('Project name:      tomatoes');
    expect(stdout).toMatch('Project name:      apples');
    // The deeply nested package fails with missing node_modules
    expect(stderr).toMatch('Missing node_modules folder');
    expect(stderr).toMatch(
      '✗ 1/4 potential projects failed to get dependencies',
    );
  });

  test('`test ruby-app --all-projects`', async () => {
    const project = await createProjectFromWorkspace('ruby-app');

    server.setCustomResponse(await project.readJSON('test-graph-result.json'));

    const { code, stdout, stderr } = await runSnykCLI('test --all-projects', {
      cwd: project.path(),
      env,
    });

    expect(code).toEqual(1);

    expect(stdout).toMatch('Package manager:   rubygems');
    expect(stdout).toMatch('Target file:       Gemfile.lock');
    expect(stderr).toEqual('');
  });

  test('`test ruby-app-thresholds --all-projects --ignore-policy`', async () => {
    const project = await createProjectFromWorkspace('ruby-app-thresholds');
    server.setCustomResponse(
      await project.readJSON('test-graph-result-medium-severity.json'),
    );
    const { code, stdout, stderr } = await runSnykCLI(
      'test --all-projects --ignore-policy',
      {
        cwd: project.path(),
        env,
      },
    );

    expect(code).toEqual(1);
    const requests = server.getRequests().filter((req: any) => {
      return req.query.ignorePolicy;
    });

    expect(requests).toHaveLength(1);
    expect(stdout).toMatch(
      'Tested 7 dependencies for known vulnerabilities, found 5 vulnerabilities, 6 vulnerable paths.',
    );
    expect(stderr).toEqual('');
  });

  test('`test mono-repo-with-ignores --all-projects` respects .snyk policy', async () => {
    const project = await createProjectFromWorkspace('mono-repo-with-ignores');

    const { code, stdout, stderr } = await runSnykCLI(
      'test --all-projects --detection-depth=3',
      {
        cwd: project.path(),
        env,
      },
    );
    const vulnerableFolderPath =
      process.platform === 'win32'
        ? 'vulnerable\\package-lock.json'
        : 'vulnerable/package-lock.json';

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test-dep-graph');
    });

    expect(backendRequests).toHaveLength(2);
    let policyCount = 0;
    backendRequests.forEach((req) => {
      expect(req.method).toEqual('POST');
      expect(req.headers['x-snyk-cli-version']).toBeDefined();
      expect(req.url).toMatch('/api/v1/test-dep-graph');
      expect(req.body.depGraph).not.toBeNull();
      expect(req.body.depGraph.pkgManager.name).toBe('npm');
      // local policy found and sent to backend
      if (req.body.targetFileRelativePath.endsWith(vulnerableFolderPath)) {
        expect(req.body.policy).toMatch('npm:node-uuid:20160328');
        policyCount += 1;
      }
    });
    expect(policyCount).toBe(1);

    expect(code).toEqual(0);

    expect(stdout).toMatch('Package manager:   npm');
    expect(stdout).toMatch('Target file:       package-lock.json');
    expect(stderr).toEqual('');
  });

  test('`test empty --all-projects`', async () => {
    const project = await createProjectFromWorkspace('empty');

    const { code, stdout, stderr } = await runSnykCLI('test --all-projects', {
      cwd: project.path(),
      env,
    });
    expect(code).toEqual(3);

    expect(stdout).toMatch('Could not detect supported target files');
    expect(stderr).toEqual('');
  });

  test('`test composer-app --all-projects`', async () => {
    const project = await createProjectFromWorkspace('composer-app');

    const { code, stdout, stderr } = await runSnykCLI('test --all-projects', {
      cwd: project.path(),
      env,
    });

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    expect(backendRequests).toHaveLength(1);
    backendRequests.forEach((req: any) => {
      expect(req.method).toEqual('POST');
      expect(req.headers['x-snyk-cli-version']).not.toBeUndefined();
      expect(req.url).toMatch('/api/v1/test');
    });

    expect(code).toEqual(0);

    expect(stdout).toMatch('Target file:       composer.lock');
    expect(stdout).toMatch('Package manager:   composer');
    expect(stderr).toEqual('');
  });

  test('`test npm NX Build Platform --all-projects --print-graph --json --fail-fast`', async () => {
    const project = await createProjectFromFixture('npm-nx-build-platform');

    const { code } = await runSnykCLI(
      'test --print-graph --json --all-projects --fail-fast',
      {
        cwd: project.path(),
        env,
      },
    );

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    expect(backendRequests).toHaveLength(0);

    expect(code).toEqual(0);
  });

  test('`test node workspaces --all-projects`', async () => {
    const project = await createProjectFromFixture('workspace-multi-type');

    const { code, stdout } = await runSnykCLI('test --all-projects', {
      cwd: project.path(),
      env,
    });

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    expect(backendRequests).toHaveLength(10);
    backendRequests.forEach((req: any) => {
      expect(req.method).toEqual('POST');
      expect(req.headers['x-snyk-cli-version']).not.toBeUndefined();
      expect(req.url).toMatch('/api/v1/test');
    });

    expect(code).toEqual(0);

    expect(stdout).toMatch('Package manager:   npm');
    expect(stdout).toMatch('Package manager:   yarn');
    expect(stdout).toMatch('Package manager:   pnpm');
  });

  test('`test one project with an invalid manifest file displays error details`', async () => {
    const tempDirName = `tempDir-${Date.now()}`;
    const tempDirPath = join(tmpdir(), tempDirName);
    await mkdir(tempDirPath, { recursive: true });

    const packageJsonPath = join(tempDirPath, 'package.json');
    await writeFile(packageJsonPath, '{{}}');

    const { code, stdout } = await runSnykCLI('test --all-projects', {
      cwd: tempDirPath,
      env,
    });

    expect(code).toEqual(2);
    expect(stdout).toContain('SNYK-CLI-0000');
    expect(stdout).toContain(
      'Failed to get dependencies for all 1 potential projects.',
    );
    expect(stdout).toContain('package.json');

    // cleanup
    try {
      await rm(tempDirPath, { recursive: true, force: true });
    } catch {
      console.warn('teardown failed');
    }
  });

  test('`test multiple projects with different invalid manifest files displays specific error details`', async () => {
    const tempDirName = `tempDir-${Date.now()}`;
    const tempDirPath = join(tmpdir(), tempDirName);
    await mkdir(tempDirPath, { recursive: true });

    const project1Path = join(tempDirPath, 'project1');
    const project2Path = join(tempDirPath, 'project2');
    await mkdir(project1Path, { recursive: true });
    await mkdir(project2Path, { recursive: true });

    const packageJson1Path = join(project1Path, 'package.json');
    await writeFile(packageJson1Path, '{ invalid json }');

    const packageJson2Path = join(project2Path, 'package.json');
    await writeFile(packageJson2Path, '{"name":}');

    const { code, stdout } = await runSnykCLI('test --all-projects', {
      cwd: tempDirPath,
      env,
    });

    expect(code).toEqual(2);
    expect(stdout).toContain('SNYK-CLI-0000');
    expect(stdout).toContain(
      'Failed to get dependencies for all 2 potential projects.',
    );

    expect(stdout).toContain(join('project1', 'package.json'));
    expect(stdout).toContain(join('project2', 'package.json'));

    // cleanup
    try {
      await rm(tempDirPath, { recursive: true, force: true });
    } catch {
      console.warn('teardown failed');
    }
  });

  test('`test pnpm-workspace --all-projects --exclude=shared` excludes specified directory', async () => {
    server.setFeatureFlag('enablePnpmCli', true);

    const project = await createProjectFromFixture(
      'pnpm-workspace-with-exclude-issue/workspace',
    );

    const { code, stdout } = await runSnykCLI(
      'test --all-projects --exclude=shared',
      {
        cwd: project.path(),
        env,
      },
    );

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    const sharedPath = join('shared', 'package.json');
    const app1Path = join('app1', 'package.json');
    const app2Path = join('app2', 'package.json');

    expect(backendRequests.length).toBe(3);
    expect(stdout).not.toMatch(sharedPath);
    expect(stdout).toMatch(app1Path);
    expect(stdout).toMatch(app2Path);
    expect(code).toEqual(0);
  });

  test('`test pnpm-workspace --all-projects --exclude-paths=shared/package.json` excludes only the specified file', async () => {
    server.setFeatureFlag('enablePnpmCli', true);

    const project = await createProjectFromFixture(
      'pnpm-workspace-with-exclude-issue/workspace',
    );

    const { code, stdout } = await runSnykCLI(
      'test --all-projects --exclude-paths=shared/package.json',
      {
        cwd: project.path(),
        env,
      },
    );

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    expect(backendRequests.length).toBe(3);
    expect(stdout).not.toMatch(join('shared', 'package.json'));
    expect(stdout).toMatch(join('app1', 'package.json'));
    expect(stdout).toMatch(join('app2', 'package.json'));
    expect(code).toEqual(0);
  });

  test('`test pnpm-workspace --all-projects --exclude-paths` with multiple paths excludes all specified files', async () => {
    server.setFeatureFlag('enablePnpmCli', true);

    const project = await createProjectFromFixture(
      'pnpm-workspace-with-exclude-issue/workspace',
    );

    const { code, stdout } = await runSnykCLI(
      'test --all-projects --exclude-paths=shared/package.json,app2/package.json',
      {
        cwd: project.path(),
        env,
      },
    );

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    expect(backendRequests.length).toBe(2);
    expect(stdout).not.toMatch(join('shared', 'package.json'));
    expect(stdout).not.toMatch(join('app2', 'package.json'));
    expect(stdout).toMatch(join('app1', 'package.json'));
    expect(code).toEqual(0);
  });

  test('`test pnpm-workspace --all-projects --exclude-paths` accepts absolute paths', async () => {
    server.setFeatureFlag('enablePnpmCli', true);

    const project = await createProjectFromFixture(
      'pnpm-workspace-with-exclude-issue/workspace',
    );

    const absolutePath = join(project.path(), 'shared', 'package.json');

    const { code, stdout } = await runSnykCLI(
      `test --all-projects --exclude-paths=${absolutePath}`,
      {
        cwd: project.path(),
        env,
      },
    );

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    expect(backendRequests.length).toBe(3);
    expect(stdout).not.toMatch(join('shared', 'package.json'));
    expect(stdout).toMatch(join('app1', 'package.json'));
    expect(stdout).toMatch(join('app2', 'package.json'));
    expect(code).toEqual(0);
  });

  test('`test pnpm-workspace --all-projects --exclude-paths=shared/package.json` does not affect other package.json files', async () => {
    server.setFeatureFlag('enablePnpmCli', true);

    const project = await createProjectFromFixture(
      'pnpm-workspace-with-exclude-issue/workspace',
    );

    const { code, stdout } = await runSnykCLI(
      'test --all-projects --exclude-paths=shared/package.json',
      {
        cwd: project.path(),
        env,
      },
    );

    expect(stdout).toMatch('package.json');
    expect(stdout).toMatch(join('app1', 'package.json'));
    expect(stdout).toMatch(join('app2', 'package.json'));
    expect(code).toEqual(0);
  });

  test('`test pnpm-workspace --all-projects --exclude=shared --detection-depth=2` excludes specified directory', async () => {
    server.setFeatureFlag('enablePnpmCli', true);

    const project = await createProjectFromFixture(
      'pnpm-workspace-with-exclude-issue/workspace',
    );

    const { code, stdout } = await runSnykCLI(
      'test --all-projects --exclude=shared --detection-depth=2',
      {
        cwd: project.path(),
        env,
      },
    );

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    expect(backendRequests.length).toBe(3);
    expect(stdout).not.toMatch(join('shared', 'package.json'));
    expect(code).toEqual(0);
  });

  test('`test pnpm-workspace --all-projects` scans all workspace projects', async () => {
    server.setFeatureFlag('enablePnpmCli', true);

    const project = await createProjectFromFixture(
      'pnpm-workspace-with-exclude-issue/workspace',
    );

    const { code, stdout } = await runSnykCLI('test --all-projects', {
      cwd: project.path(),
      env,
    });

    const backendRequests = server.getRequests().filter((req: any) => {
      return req.url.includes('/api/v1/test');
    });

    expect(backendRequests.length).toBe(4);
    expect(stdout).toMatch(join('app1', 'package.json'));
    expect(stdout).toMatch(join('app2', 'package.json'));
    expect(stdout).toMatch(join('shared', 'package.json'));
    expect(code).toEqual(0);
  });

  const symlinksSupported = ((): boolean => {
    const probe = mkdtempSync(join(tmpdir(), 'snyk-symlink-probe-'));
    try {
      symlinkSync(probe, join(probe, 'link'), 'junction');
      return true;
    } catch {
      return false;
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  })();
  const describeWithSymlinks = symlinksSupported ? describe : describe.skip;

  describeWithSymlinks('symbolic links', () => {
    test('`test --all-projects` does not scan a project reached through a symbolic link', async () => {
      const project = await createProjectFromWorkspace('ruby-app');
      const outsideProject = await createProjectFromWorkspace('ruby-app');
      symlinkSync(
        outsideProject.path(),
        project.path('linked-outside-project'),
        'junction',
      );
      server.setCustomResponse(
        await project.readJSON('test-graph-result.json'),
      );

      const { stdout } = await runSnykCLI('test --all-projects', {
        cwd: project.path(),
        env,
      });

      expect(stdout).toMatch('Target file:       Gemfile.lock');
      expect(stdout).not.toMatch('linked-outside-project');
      expect(stdout.match(/Target file:/g)).toHaveLength(1);

      await outsideProject.remove();
      await project.remove();
    });

    test('`test --all-projects` fails when the scan root is a symbolic link', async () => {
      const project = await createProjectFromWorkspace('ruby-app');
      const linkedRoot = join(dirname(project.path()), 'linked-root');
      symlinkSync(project.path(), linkedRoot, 'junction');

      const { code, stdout } = await runSnykCLI(
        `test ${linkedRoot} --all-projects --json`,
        { cwd: dirname(project.path()), env },
      );

      expect(code).not.toEqual(0);
      expect(JSON.parse(stdout).error).toMatch(
        `${linkedRoot} is a symbolic link. Snyk does not follow symbolic links; pass the real path instead: ${realpathSync.native(project.path())}`,
      );

      await project.remove();
    });
  });
});
