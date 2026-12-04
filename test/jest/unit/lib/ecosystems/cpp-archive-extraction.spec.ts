import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as tar from 'tar';
import { scan } from 'snyk-cpp-plugin';

describe('snyk-cpp-plugin archive extraction', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpp-archive-'));
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('fingerprints source files found inside a tar archive', async () => {
    const sourceDir = path.join(workDir, 'source');
    fs.mkdirSync(sourceDir);
    fs.writeFileSync(
      path.join(sourceDir, 'inside-archive.c'),
      'int main(void) { return 0; }\n',
    );
    const projectDir = path.join(workDir, 'project');
    fs.mkdirSync(projectDir);
    await tar.c(
      { file: path.join(projectDir, 'bundle.tgz'), gzip: true, cwd: sourceDir },
      ['inside-archive.c'],
    );

    const result = await scan({ path: projectDir, 'max-depth': 1 });

    const fingerprintedPaths = result.scanResults[0].facts[0].data.map(
      (signature: { path: string }) => signature.path,
    );
    expect(fingerprintedPaths).toContain(
      path.join('bundle.tgz', 'inside-archive.c'),
    );
  });
});
