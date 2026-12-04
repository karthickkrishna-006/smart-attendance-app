/// Attendance corrections: a worker or supervisor asks to fix their OWN
/// attendance for one of the last 7 days; an officer or Zonal Secretary of the
/// area approves or rejects. Pure logic (no Flutter / Firebase), mirrored by
/// the security rules in firestore.rules (`correctionRequests`).
library;

enum CorrectionKind {
  missedCheckIn('missed_check_in'),
  missedCheckOut('missed_check_out'),
  wrongTime('wrong_time'),
  wrongLocation('wrong_location'),
  other('other');

  const CorrectionKind(this.key);
  final String key;

  static CorrectionKind? fromKey(String? key) {
    for (final k in CorrectionKind.values) {
      if (k.key == key) return k;
    }
    return null;
  }
}

enum CorrectionStatus {
  pending,
  approved,
  rejected,
  withdrawn;

  static CorrectionStatus fromKey(String? key) {
    for (final s in CorrectionStatus.values) {
      if (s.name == key) return s;
    }
    return CorrectionStatus.pending;
  }
}

/// At most this many requests per person per day (the id ends in 1..3).
const maxCorrectionsPerDay = 3;

/// A correction may be asked for today and the 7 days before.
const correctionWindowDays = 7;

const minReasonLength = 10;
const maxReasonLength = 500;

String _two(int n) => n.toString().padLeft(2, '0');

/// yyyy-MM-dd of an instant in India time (UTC+5:30), the day key used by the
/// security rules, whatever time zone the phone is set to.
String istDateKey(DateTime instant) {
  final t = instant.toUtc().add(const Duration(hours: 5, minutes: 30));
  return '${t.year.toString().padLeft(4, '0')}-${_two(t.month)}-${_two(t.day)}';
}

/// The India-time day keys a correction may be requested for, today first.
List<String> correctionDates(DateTime now) =>
    [for (var i = 0; i <= correctionWindowDays; i++) istDateKey(now.subtract(Duration(days: i)))];

bool isCorrectionDateAllowed(String date, DateTime now) => correctionDates(now).contains(date);

/// `correctionRequests/{uid}_{yyyy-MM-dd}_{1..3}`.
String correctionId(String uid, String date, int n) => '${uid}_${date}_$n';

/// The next free number (1..3) for [uid] on [date], or null when the day's
/// three requests are used. [takenIds] are the ids already stored.
int? nextCorrectionNumber(Iterable<String> takenIds, String uid, String date) {
  for (var n = 1; n <= maxCorrectionsPerDay; n++) {
    if (!takenIds.contains(correctionId(uid, date, n))) return n;
  }
  return null;
}

/// Why a draft request cannot be sent, as a text key (see strings.dart), or
/// null when it is fine. The same checks the security rules make.
String? validateCorrection({
  required CorrectionKind kind,
  required String date,
  required String reason,
  required DateTime now,
  DateTime? checkIn,
  DateTime? checkOut,
}) {
  if (!isCorrectionDateAllowed(date, now)) return 'corrErrDate';
  final r = reason.trim();
  if (r.length < minReasonLength || r.length > maxReasonLength) return 'corrErrReason';
  if (kind == CorrectionKind.missedCheckIn && checkIn == null) return 'corrErrTimeNeeded';
  if (kind == CorrectionKind.missedCheckOut && checkOut == null) return 'corrErrTimeNeeded';
  if (kind == CorrectionKind.wrongTime && checkIn == null && checkOut == null) return 'corrErrTimeNeeded';
  for (final t in [checkIn, checkOut]) {
    if (t == null) continue;
    if (t.isAfter(now)) return 'corrErrFuture';
    if (istDateKey(t) != date) return 'corrErrDay';
  }
  if (checkIn != null && checkOut != null && !checkOut.isAfter(checkIn)) return 'corrErrOrder';
  return null;
}

/// The times that count for a day: the recorded ones, replaced by the agreed
/// ones when an approved correction stamped the record. The original
/// check-in is never edited; this is how reports read it.
class EffectiveTimes {
  const EffectiveTimes({this.checkIn, this.checkOut, this.corrected = false});

  final DateTime? checkIn;
  final DateTime? checkOut;
  final bool corrected;

  /// Time worked, when both times are known and in order.
  Duration? get worked {
    final a = checkIn, b = checkOut;
    if (a == null || b == null || !b.isAfter(a)) return null;
    return b.difference(a);
  }
}

EffectiveTimes effectiveTimes({
  DateTime? recordedIn,
  DateTime? recordedOut,
  DateTime? correctedIn,
  DateTime? correctedOut,
}) =>
    EffectiveTimes(
      checkIn: correctedIn ?? recordedIn,
      checkOut: correctedOut ?? recordedOut,
      corrected: correctedIn != null || correctedOut != null,
    );
