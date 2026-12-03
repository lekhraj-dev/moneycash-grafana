import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EMAIL_CORRECT_MESSAGE,
  extractEmailDomain,
  isDisposableEmailDomain,
  isParkingOrNullMx,
  isValidContactEmail,
  isValidEmail,
  normalizeEmail,
} from './email.util.ts';

describe('email.util', () => {
  it('normalizes trim + lowercase', () => {
    assert.equal(normalizeEmail('  Foo.Bar@Example.COM '), 'foo.bar@example.com');
  });

  it('accepts well-formed contact emails', () => {
    assert.equal(isValidContactEmail('borrower@gmail.com'), true);
    assert.equal(isValidContactEmail('a.b+tag@mail.example.co.in'), true);
  });

  it('rejects malformed emails and domains', () => {
    assert.equal(isValidContactEmail(''), false);
    assert.equal(isValidContactEmail('not-an-email'), false);
    assert.equal(isValidContactEmail('user@'), false);
    assert.equal(isValidContactEmail('@gmail.com'), false);
    assert.equal(isValidContactEmail('user@.com'), false);
    assert.equal(isValidContactEmail('user@gmail'), false);
    assert.equal(isValidContactEmail('user@gmail..com'), false);
  });

  it('enforces length limits', () => {
    assert.equal(isValidEmail(`${'a'.repeat(90)}@example.com`), false);
    assert.equal(isValidContactEmail(`${'a'.repeat(140)}@example.com`), false);
  });

  it('extracts the domain part', () => {
    assert.equal(extractEmailDomain('user@gmail.com'), 'gmail.com');
    assert.equal(extractEmailDomain('a@b.co.in'), 'b.co.in');
    assert.equal(extractEmailDomain('nodomain'), null);
    assert.equal(extractEmailDomain('user@'), null);
  });

  it('flags disposable domains', () => {
    assert.equal(isDisposableEmailDomain('mailinator.com'), true);
    assert.equal(isDisposableEmailDomain('foo.mailinator.com'), true);
    assert.equal(isDisposableEmailDomain('gmail.com'), false);
  });

  it('flags parking / null MX exchanges (dasd.com case)', () => {
    assert.equal(isParkingOrNullMx(['mail.pickelhost.com']), true);
    assert.equal(isParkingOrNullMx(['.']), true);
    assert.equal(isParkingOrNullMx([]), true);
    assert.equal(isParkingOrNullMx(['gmail-smtp-in.l.google.com']), false);
    assert.equal(
      isParkingOrNullMx(['mail.pickelhost.com', 'gmail-smtp-in.l.google.com']),
      false,
    );
  });

  it('exports the shared lead-intake message', () => {
    assert.match(EMAIL_CORRECT_MESSAGE, /correct email id/i);
  });
});
