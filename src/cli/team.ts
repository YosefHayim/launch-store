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
import { type CommandReport, runReportedCommand } from '#src/cli/command-report';
import type { CliUi } from '#src/cli/ui';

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

export function runTeamCommand(teamCommand: TeamCommandRequest): Promise<void> {
  return runReportedCommand('team', teamCommand, listTeamAccounts);
}

async function listTeamAccounts(teamCommand: TeamCommandRequest): Promise<CommandReport> {
  const storeAccess = teamCommand.storeAccess ?? createStoreAccess();

  teamCommand.ui.intro('launch team');

  const client = await storeAccess.getAppleClient();

  switch (teamCommand.teamTask.action) {
    case 'users': {
      const teamMembers = await listTeamMembers(client);

      if (teamMembers.length == 0) {
        return {
          agentFields: { teamMembers },
          noteTitle: null,
          noteLines: [],
          closingLine: 'No team members.',
        };
      }

      return {
        agentFields: { teamMembers },
        noteTitle: `${teamMembers.length} team members`,
        noteLines: teamMembers.map(describeTeamMember),
        closingLine: 'Read only.',
      };
    }
    case 'sandbox-testers': {
      const sandboxTesters = await listSandboxTesters(client);

      if (sandboxTesters.length == 0) {
        return {
          agentFields: { sandboxTesters },
          noteTitle: null,
          noteLines: [],
          closingLine: 'No sandbox testers.',
        };
      }

      return {
        agentFields: { sandboxTesters },
        noteTitle: `${sandboxTesters.length} sandbox testers`,
        noteLines: sandboxTesters.map(describeSandboxTester),
        closingLine: 'Read only.',
      };
    }
  }
}

function describeTeamMember(teamMember: TeamMember): string {
  const roles = teamMember.access.roles;
  const memberParts = [describePersonName(teamMember), teamMember.username ?? teamMember.id];

  if (roles != null) {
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

  if (territory != null) {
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
