import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {isAbsolute, join, relative, sep} from 'node:path';

function inside(directory: string, path: string): boolean {
  const part = relative(directory, path);
  return part === '' || !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

/** Historical inputs stay outside the checkout and are only opened in an opt-in run. */
export function privateFixturePath(name: string): string | undefined {
  const configured = process.env.DABSTEB_PRIVATE_FIXTURE_ROOT;
  if (!configured) return;
  if (!isAbsolute(configured)) throw new Error('DABSTEB_PRIVATE_FIXTURE_ROOT must be an absolute path');
  const directory = realpathSync(configured);
  if (inside(realpathSync(process.cwd()), directory)) throw new Error('Use a fixture directory outside this checkout');
  const source = join(directory, name);
  if (!inside(directory, source)) throw new Error('Fixture outside its configured directory');
  if (!existsSync(source)) return;
  const path = realpathSync(source);
  if (!inside(directory, path)) throw new Error('Fixture outside its configured directory');
  return path;
}

export function readPrivateFixture(name: string): string {
  const path = privateFixturePath(name);
  if (!path) throw new Error('Missing local opt-in fixture: ' + name);
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
}
