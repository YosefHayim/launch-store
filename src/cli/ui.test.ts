import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { escapeTerminalControls, removeTerminalControls } from '#src/cli/ui';

describe('removeTerminalControls', function describeTerminalControlRemoval() {
  it('removes escape codes, carriage returns, and C1 codes', function removeEscapeCodes() {
    assert.equal(
      removeTerminalControls('Demo\u001b[2J\u001b]0;owned\u0007 app\r\u009b31m'),
      'Demo[2J]0;owned app31m',
    );
  });

  it('removes the marks that flip the text direction', function removeDirectionMarks() {
    assert.equal(removeTerminalControls('key\u202Egp8.\u2066x\u2069'), 'keygp8.x');
  });

  it('keeps new lines, tabs, and ordinary text', function keepLayout() {
    assert.equal(removeTerminalControls('Build 42\tready\nכן — ✓'), 'Build 42\tready\nכן — ✓');
  });
});

describe('escapeTerminalControls', function describeTerminalControlEscapes() {
  it('writes each control as a visible escape', function writeVisibleEscapes() {
    assert.equal(escapeTerminalControls('Demo\u001b[2J\u202E'), 'Demo\\u001b[2J\\u202e');
  });

  it('keeps a JSON line parsing to the same store text', function keepJsonText() {
    const storeReview = { title: 'אפליקציה \u2067טובה\u2069', body: 'ok\u009b31m\u007f' };
    const printedLine = escapeTerminalControls(JSON.stringify(storeReview));

    assert.doesNotMatch(printedLine, /[\u007f-\u009f\u2066-\u2069]/u);
    assert.deepEqual(JSON.parse(printedLine), storeReview);
  });
});
