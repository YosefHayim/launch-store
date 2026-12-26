// launch team lists who can reach the app in App Store Connect: team members with
// their roles, and the sandbox Apple Accounts that test in-app purchases. Read only.

import { parseArgs } from 'node:util';

import {
  listSandboxTesters,
  listTeamMembers,
  type SandboxTester,
  type TeamMember,
} from '#src/apple/team-accounts';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { rejectExtraWords, usageError } from '#src/cli/command-arguments';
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

export function parseTeamArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
    },
  });
  const teamTask = parseTeamTask(words[0]);

  rejectExtraWords(words, 1);

  return { teamTask, isAgentReportRequested: flags.json };
}

function parseTeamTask(action: string | undefined): TeamTask {
  switch (action) {
    case 'users':
    case 'sandbox-testers':
      return { action };
    default:
      throw usageError('team needs users or sandbox-testers.');
  }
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
