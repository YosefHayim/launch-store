// launch team lists who can reach the app in App Store Connect: team members with
// their roles, and the sandbox Apple Accounts that test in-app purchases. Read only.

import {
  listSandboxTesters,
  listTeamMembers,
  type SandboxTester,
  type TeamMember,
} from '#src/apple/team-accounts';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { type CliUi, printAgentReport } from '#src/cli/ui';

export interface TeamTask {
  action: 'users' | 'sandbox-testers';
}

export interface TeamCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  teamTask: TeamTask;
  isAgentReportRequested?: boolean;
  storeAccess?: StoreAccess;
}

export async function runTeamCommand(request: TeamCommandRequest): Promise<void> {
  const out = request.out ?? console.log;
  const isAgentReportRequested = request.isAgentReportRequested == true;
  const storeAccess = request.storeAccess ?? createStoreAccess();

  if (!isAgentReportRequested) {
    request.ui.intro('launch team');
  }

  const client = await storeAccess.getAppleClient();

  switch (request.teamTask.action) {
    case 'users': {
      const teamMembers = await listTeamMembers(client);

      if (isAgentReportRequested) {
        printAgentReport(out, 'team', { teamMembers });

        return;
      }

      const hasNoTeamMembers = teamMembers.length == 0;

      if (hasNoTeamMembers) {
        request.ui.outro('No team members.');

        return;
      }

      request.ui.note(
        teamMembers.map(describeTeamMember).join('\n'),
        `${teamMembers.length} team members`,
      );
      request.ui.outro('Read only.');

      return;
    }
    case 'sandbox-testers': {
      const sandboxTesters = await listSandboxTesters(client);

      if (isAgentReportRequested) {
        printAgentReport(out, 'team', { sandboxTesters });

        return;
      }

      const hasNoSandboxTesters = sandboxTesters.length == 0;

      if (hasNoSandboxTesters) {
        request.ui.outro('No sandbox testers.');

        return;
      }

      request.ui.note(
        sandboxTesters.map(describeSandboxTester).join('\n'),
        `${sandboxTesters.length} sandbox testers`,
      );
      request.ui.outro('Read only.');

      return;
    }
  }
}

function describeTeamMember(teamMember: TeamMember): string {
  const roles = teamMember.access.roles;
  const memberParts = [describePersonName(teamMember), teamMember.username ?? teamMember.id];
  const hasRoles = roles != null;

  if (hasRoles) {
    memberParts.push(roles.join(', '));
  }

  return memberParts.join('  ');
}

function describeSandboxTester(sandboxTester: SandboxTester): string {
  const testerParts = [
    describePersonName(sandboxTester),
    sandboxTester.accountName ?? sandboxTester.id,
  ];
  const territory = sandboxTester.territory;
  const hasTerritory = territory != null;

  if (hasTerritory) {
    testerParts.push(territory);
  }

  return testerParts.join('  ');
}

function describePersonName(person: Pick<TeamMember, 'firstName' | 'lastName'>): string {
  const nameParts = [person.firstName, person.lastName].filter(function isNamePart(namePart) {
    return namePart != null;
  });

  return nameParts.join(' ');
}
