/** The small public shape of launch.config.ts. */

export type Platform = 'ios' | 'android';

export type AppReleaseType = 'manual' | 'afterApproval';

export interface IosConfig {
  name: string;
  bundleId: string;
  version: string;
  buildNumber: number;
  scheme: string;
  projectPath: string;
  releaseType?: AppReleaseType;
}

export interface AndroidConfig {
  name: string;
  packageName: string;
  version: string;
  versionCode: number;
  track: string;
  projectPath: string;
  releaseNotes?: Record<string, string>;
  rolloutFraction?: number;
}

export interface LaunchConfig {
  name: string;
  projectPath: string;
  ios?: IosConfig;
  android?: AndroidConfig;
}

export interface AppleCredentials {
  keyId: string;
  issuerId: string;
  privateKey: string;
}

export interface SigningAssets {
  bundleIdId: string;
  certificateId: string;
  certificateName: string;
  profileName: string;
  teamId: string;
  identityAccount: string;
}

export interface CommandOptions {
  cwd?: string;
  env?: Record<string, string>;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(command: string, args: readonly string[], options?: CommandOptions): Promise<CommandResult>;
}

export interface ShipResult {
  platform: Platform;
  artifact: string;
  uploaded: boolean;
  submitted: boolean;
  details: string[];
}
