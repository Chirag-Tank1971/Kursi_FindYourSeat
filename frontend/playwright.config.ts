import { defineConfig } from '@playwright/test';

// PW_BASE_URL=http://localhost:3001 runs the tests against an already running
// dev server (quick, while working); without it they build-and-start their own
// production server, as CI does.
const external = process.env.PW_BASE_URL;

export default defineConfig({
  testDir: './tests',
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  use: {
    baseURL: external ?? 'http://127.0.0.1:3117',
    viewport: { width: 1100, height: 800 },
    reducedMotion: 'reduce',
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: external ? undefined : {
    command: 'node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3117',
    url: 'http://127.0.0.1:3117',
    timeout: 60_000,
  },
});
