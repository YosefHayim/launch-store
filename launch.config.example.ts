import { defineConfig } from 'launch-store';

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
    releaseType: 'afterApproval',
  },
  android: {
    name: 'Demo',
    packageName: 'com.example.demo',
    version: '1.0.0',
    versionCode: 1,
    track: 'internal',
    projectPath: '.',
    releaseNotes: { 'en-US': 'Faster startup.' },
    rolloutFraction: 0.1,
  },
});
