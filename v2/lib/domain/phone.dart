/// Mobile numbers for sign-in by SMS code. Pure logic (no Flutter / Firebase).
library;

/// Seconds a person waits before asking for the SMS code again.
const resendSeconds = 30;

final _mobile = RegExp(r'^[6-9][0-9]{9}$');
final _mobileKey = RegExp(r'^\+91[6-9][0-9]{9}$');
final _otp = RegExp(r'^[0-9]{6}$');

/// An Indian mobile number as people type it (`98765 43210`, `098765-43210`,
/// `+91 98765 43210`, `91 9876543210`) turned into `+919876543210`, or null
/// when it is not a valid 10-digit mobile number.
String? normalizeIndianMobile(String input) {
  var d = input.replaceAll(RegExp(r'[\s\-().]'), '');
  if (d.startsWith('+91')) {
    d = d.substring(3);
  } else if (d.startsWith('0091')) {
    d = d.substring(4);
  } else if (d.length == 12 && d.startsWith('91')) {
    d = d.substring(2);
  } else if (d.length == 11 && d.startsWith('0')) {
    d = d.substring(1);
  }
  return _mobile.hasMatch(d) ? '+91$d' : null;
}

/// True for the stored form `+91XXXXXXXXXX` (how a mobile number appears as a
/// person's sign-in ID in the database).
bool isMobileKey(String s) => _mobileKey.hasMatch(s);

/// `+919876543210` shown as `+91 98765 43210`.
String formatMobile(String e164) {
  if (!isMobileKey(e164)) return e164;
  return '+91 ${e164.substring(3, 8)} ${e164.substring(8)}';
}

bool isOtpComplete(String code) => _otp.hasMatch(code);

/// Seconds left before "send again" is allowed.
int resendRemaining(DateTime sentAt, DateTime now) {
  final left = resendSeconds - now.difference(sentAt).inSeconds;
  return left < 0 ? 0 : (left > resendSeconds ? resendSeconds : left);
}
