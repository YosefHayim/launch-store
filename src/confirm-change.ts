// One confirmation gate for every command that changes a store.

export interface ChangeConfirmation {
  confirm(message: string): Promise<boolean>;
}

export interface ChangeApproval {
  yes: boolean;
  confirmation?: ChangeConfirmation | undefined;
}

export async function confirmChange(approval: ChangeApproval, message: string): Promise<void> {
  if (approval.yes) {
    return;
  }

  const confirmation = approval.confirmation;

  if (confirmation == null) {
    throw new Error(
      'This change needs your approval. Run the command in a terminal, or add --yes.',
    );
  }

  const isApproved = await confirmation.confirm(message);

  if (!isApproved) {
    throw new Error('Cancelled.');
  }
}
