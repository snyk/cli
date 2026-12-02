import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as tar from 'tar';
import { isArchive } from '../../../../../src/lib/iac/file-utils';

describe('isArchive', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'is-archive-'));
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('returns true for a gzipped tar archive', async () => {
    fs.writeFileSync(path.join(workDir, 'main.tf'), 'resource {}');
    const archivePath = path.join(workDir, 'archive.tgz');
    await tar.c({ file: archivePath, gzip: true, cwd: workDir }, ['main.tf']);

    await expect(isArchive(archivePath)).resolves.toBe(true);
  });

  it('returns false for a file that is not an archive', async () => {
    const filePath = path.join(workDir, 'main.tf');
    fs.writeFileSync(filePath, 'resource {}'.repeat(100));

    await expect(isArchive(filePath)).resolves.toBe(false);
  });

  it('returns false for a missing file', async () => {
    await expect(isArchive(path.join(workDir, 'missing.tgz'))).resolves.toBe(
      false,
    );
  });
});
