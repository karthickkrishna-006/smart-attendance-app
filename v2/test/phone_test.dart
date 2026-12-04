import 'package:field_monitor/domain/phone.dart';
import 'package:field_monitor/domain/session.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('mobile numbers typed in any common way become +91XXXXXXXXXX', () {
    for (final typed in ['9876543210', '98765 43210', '98765-43210', '098765 43210', '91 9876543210', '+91 98765 43210', '+919876543210', '0091 9876543210', ' (98765) 43210 ']) {
      expect(normalizeIndianMobile(typed), '+919876543210', reason: typed);
    }
  });

  test('numbers that cannot be a mobile are refused', () {
    for (final typed in ['', '12345', '5876543210', '98765432101', '+1 9876543210', 'abcdefghij', '98765 4321', 'a@b.in']) {
      expect(normalizeIndianMobile(typed), isNull, reason: typed);
    }
  });

  test('stored form and display form', () {
    expect(isMobileKey('+919876543210'), isTrue);
    expect(isMobileKey('9876543210'), isFalse);
    expect(isMobileKey('+915876543210'), isFalse);
    expect(isMobileKey('a@b.in'), isFalse);
    expect(formatMobile('+919876543210'), '+91 98765 43210');
    expect(formatMobile('a@b.in'), 'a@b.in');
  });

  test('the six-digit code', () {
    expect(isOtpComplete('123456'), isTrue);
    for (final c in ['', '12345', '1234567', '12345a', '12 456']) {
      expect(isOtpComplete(c), isFalse, reason: c);
    }
  });

  test('the resend countdown runs from 30 seconds to zero', () {
    final t = DateTime.utc(2026, 12, 4, 4, 0, 0);
    expect(resendRemaining(t, t), resendSeconds);
    expect(resendRemaining(t, t.add(const Duration(seconds: 10))), resendSeconds - 10);
    expect(resendRemaining(t, t.add(const Duration(seconds: 30))), 0);
    expect(resendRemaining(t, t.add(const Duration(minutes: 5))), 0);
    expect(resendRemaining(t, t.subtract(const Duration(seconds: 5))), resendSeconds);
  });

  test('a person is filed under their e-mail (lower case) or their +91 number', () {
    expect(emailKey('  Ravi@Gmail.COM '), 'ravi@gmail.com');
    expect(emailKey('98765 43210'), '+919876543210');
    expect(emailKey('+91 98765 43210'), '+919876543210');
    expect(emailKey('not a number'), 'not a number');
  });
}
