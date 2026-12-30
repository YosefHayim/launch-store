import assert from 'node:assert/strict';
import test from 'node:test';

import { confirmChange } from '#src/confirm-change';

test('--yes changes the store without a question', async function skipQuestion(): Promise<void> {
  const questions: string[] = [];

  await confirmChange(
    {
      yes: true,
      confirmation: {
        async confirm(question) {
          questions.push(question);

          return false;
        },
      },
    },
    'Revoke the certificate?',
  );

  assert.deepEqual(questions, []);
});

test('a change is refused when nobody can be asked and --yes is missing', async function refuseWithoutAnswer(): Promise<void> {
  await assert.rejects(confirmChange({ yes: false }, 'Revoke the certificate?'), {
    message: 'This change needs your approval. Run the command in a terminal, or add --yes.',
  });
});
