export function describeUsage(): string {
  return `launch — publish mobile apps with as little store UI as possible

Commands:
  init            Write launch.config.ts and save store credentials
  doctor          Check tools, credentials, and App Store prerequisites
  upload          Build, sign, and upload to TestFlight and the Play internal track
  share           Upload an AAB to Play internal app sharing and print its install link
  prices <amount> <code>  List the price in every region (iOS: territory USA; Android: currency USD)
  submit          Send the iOS build to App Review; promote the Play build to its track
  release         Publish an approved iOS version that waits for you (manual release)
  reviews list    List the newest customer reviews (Play: only the last week)
  reviews get <id> Show one review and its reply
  reviews reply <id> "<reply>"  Publish or replace the reply to a review
  status          Show the last upload
  plan            Show what sync would change in the stores (read-only)
  sync            Apply launch.config.ts store settings after one confirmation
  snapshot list   List the store states sync saved before it wrote (.launch/snapshots)
  snapshot diff <id>    Show what restoring a snapshot would change (read-only)
  snapshot restore <id> Put a snapshot back after one confirmation
  adopt           Pull live store settings into launch.config.ts after one confirmation
  testflight status   Show beta review and what to test for the build in launch.config.ts
  testflight submit   Set what to test, add the build to groups, and send it to beta review
  testflight feedback List the newest tester screenshots and crash reports
  testflight crash-log <id> Show the crash log of one feedback
  team users      List App Store Connect team members and their roles
  team sandbox-testers  List sandbox Apple Accounts for in-app purchase tests
  reports sales <YYYY-MM-DD|YYYY-MM|YYYY>  Download a sales summary (needs ios.vendorNumber)
  reports finance <YYYY-MM>  Download the finance report for an Apple fiscal month
  reports vitals        Daily Play crash and ANR rates for the last 28 days
  credentials certificates list|create  List Apple certificates, or make a new one with its profile
  credentials certificates revoke <id>  Revoke an Apple certificate
  credentials profiles list|create      List profiles, or make a new App Store profile
  credentials profiles delete <id>      Delete a provisioning profile
  credentials devices list              List registered test devices
  credentials devices register <name> <udid>  Register an iOS test device
  credentials devices disable <id>      Disable a device (Apple has no delete)
  credentials keystore status|create    Show or make the Play upload keystore (keychain)
  credentials keystore import <file>    Save an existing upload keystore in the keychain
  rollout status  Read live phased-release or Play track state
  rollout hold    Pause an Apple phased release or halt a Play rollout
  rollout resume  Resume a paused or halted rollout
  rollout complete Release to all users now
  rollout schedule Start Apple's seven-day phased release (Play: you do this in Play Console)
  migrate eas|fastlane  Write launch.config.ts from an EAS or fastlane setup (no secrets copied)

Flags:
  --config <path>       Use another launch.config.ts
  --platform ios|android Upload, price, submit, release, review, or roll out one platform
  -y, --yes             Approve changes without a question, for CI (upload, share, submit, release, reviews, rollout, sync, snapshot, adopt, testflight, credentials)
  --json                Machine-readable output (doctor, share, prices, submit, release, reviews, status, rollout, plan, sync, snapshot, adopt, testflight, team, reports, credentials, migrate)
  --live                Read live store state (status only)
  --readiness           List the steps you still do by hand, with links (status only)
  --dry-run             Preview without writing (upload, sync, migrate)
  --version-code <n>    Target one Play release (submit, rollout)
  --from-track <name>   Promote from this Play track, not internal (submit)
  --aab <path>          Share this AAB instead of building one (share)
  --out <dir>           Write the migrated files to this folder (migrate)
  --force               Replace an existing launch.config.ts (migrate)

One-time UI: create an ASC API key, create the App Store app record, accept agreements/tax/banking.
`;
}
