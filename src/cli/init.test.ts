import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createAppIdSuggestion } from '#src/cli/init';

describe('createAppIdSuggestion', function describeAppIdSuggestion() {
  it('reverses the domain and adds the app name', function suggestFromDomain() {
    assert.equal(createAppIdSuggestion('acme.com', 'Cal Friend AI'), 'com.acme.calfriendai');
  });

  it('drops the web address, www, and characters the stores reject', function cleanDomain() {
    assert.equal(
      createAppIdSuggestion('https://www.Acme-Labs.co.uk/about', 'Demo_App!'),
      'uk.co.acmelabs.demoapp',
    );
  });

  it('starts each part with a letter', function startPartsWithLetters() {
    assert.equal(createAppIdSuggestion('42labs.io', '3D Viewer'), 'io.labs.dviewer');
  });

  it('names the app part app when the app name has no letters', function useAppForDigitsOnly() {
    assert.equal(createAppIdSuggestion('acme.com', '2048'), 'com.acme.app');
  });

  it('rejects a domain with no letters', function rejectEmptyDomain() {
    assert.throws(
      function suggestWithoutDomain() {
        return createAppIdSuggestion('---', 'Demo');
      },
      { message: '--- has no letters to use in an app ID. Enter a domain such as acme.com.' },
    );
  });
});
