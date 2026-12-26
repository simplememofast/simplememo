import { existsSync } from 'node:fs';

// Keep local Git fixtures isolated even on Macs where /usr/bin/git launches
// Xcode's interactive setup for a fresh HOME. Never inherit a developer's env.
export function actGitFixtureEnv(home) {
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
  const tools = '/Library/Developer/CommandLineTools';
  if (process.platform === 'darwin' && existsSync(tools + '/usr/bin/git')) env.DEVELOPER_DIR = tools;
  return env;
}
