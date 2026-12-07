import { defineConfig } from './src/index.ts';

export default defineConfig({
  name: 'Demo',
  projectPath: '.',
  ios: {
    name: 'Demo',
    bundleId: 'com.example.demo',
    version: '1.0.0',
    buildNumber: 1,
    scheme: 'Demo',
    projectPath: '.',
  },
  android: {
    name: 'Demo',
    packageName: 'com.example.demo',
    version: '1.0.0',
    versionCode: 1,
    track: 'internal',
    projectPath: '.',
  },
});
