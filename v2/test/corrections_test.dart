import 'package:field_monitor/domain/corrections.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  // 2026-12-03 10:00 India time = 04:30 UTC.
  final now = DateTime.utc(2026, 12, 3, 4, 30);

  test('day keys follow India time, whatever the phone clock says', () {
    expect(istDateKey(DateTime.utc(2026, 12, 3, 4, 30)), '2026-12-03');
    // 19:00 UTC on the 2nd is already 00:30 on the 3rd in India.
    expect(istDateKey(DateTime.utc(2026, 12, 2, 19, 0)), '2026-12-03');
    expect(istDateKey(DateTime.utc(2026, 12, 2, 18, 29)), '2026-12-02');
  });

  test('a correction can be asked for today and the 7 days before, no more', () {
    expect(correctionDates(now).length, 8);
    expect(correctionDates(now).first, '2026-12-03');
    expect(correctionDates(now).last, '2026-11-26');
    expect(isCorrectionDateAllowed('2026-11-26', now), isTrue);
    expect(isCorrectionDateAllowed('2026-11-25', now), isFalse);
    expect(isCorrectionDateAllowed('2026-12-04', now), isFalse);
    expect(isCorrectionDateAllowed('not-a-date', now), isFalse);
  });

  test('at most three requests a day, numbered 1 to 3', () {
    expect(correctionId('u1', '2026-12-02', 2), 'u1_2026-12-02_2');
    expect(nextCorrectionNumber(const [], 'u1', '2026-12-02'), 1);
    expect(nextCorrectionNumber(const ['u1_2026-12-02_1', 'u1_2026-12-02_3'], 'u1', '2026-12-02'), 2);
    expect(nextCorrectionNumber(const ['u1_2026-12-02_1', 'u1_2026-12-02_2', 'u1_2026-12-02_3'], 'u1', '2026-12-02'), isNull);
    // Another day or another person is not affected.
    expect(nextCorrectionNumber(const ['u1_2026-12-02_1'], 'u2', '2026-12-02'), 1);
    expect(nextCorrectionNumber(const ['u1_2026-12-02_1'], 'u1', '2026-12-01'), 1);
  });

  group('validation (same checks as the security rules)', () {
    const reason = 'My phone was switched off at the gate';
    // 09:05 India time on the 2nd.
    final nineFive = DateTime.utc(2026, 12, 2, 3, 35);
    final fivePm = DateTime.utc(2026, 12, 2, 12, 0);

    String? check({CorrectionKind kind = CorrectionKind.missedCheckIn, String date = '2026-12-02', String r = reason, DateTime? i, DateTime? o}) =>
        validateCorrection(kind: kind, date: date, reason: r, now: now, checkIn: i, checkOut: o);

    test('a complete request is accepted', () {
      expect(check(i: nineFive), isNull);
      expect(check(kind: CorrectionKind.missedCheckOut, o: fivePm), isNull);
      expect(check(kind: CorrectionKind.wrongTime, i: nineFive, o: fivePm), isNull);
      expect(check(kind: CorrectionKind.wrongLocation), isNull);
      expect(check(kind: CorrectionKind.other, r: '  $reason  '), isNull);
    });

    test('refused with a reason key', () {
      expect(check(i: nineFive, date: '2026-11-20'), 'corrErrDate');
      expect(check(i: nineFive, r: 'late'), 'corrErrReason');
      expect(check(i: nineFive, r: 'x' * 501), 'corrErrReason');
      expect(check(), 'corrErrTimeNeeded');
      expect(check(kind: CorrectionKind.missedCheckOut), 'corrErrTimeNeeded');
      expect(check(kind: CorrectionKind.wrongTime), 'corrErrTimeNeeded');
      expect(check(i: DateTime.utc(2026, 12, 1, 3, 35)), 'corrErrDay');
      expect(check(date: '2026-12-03', i: DateTime.utc(2026, 12, 3, 9, 0)), 'corrErrFuture');
      expect(check(kind: CorrectionKind.wrongTime, i: fivePm, o: nineFive), 'corrErrOrder');
      expect(check(kind: CorrectionKind.wrongTime, i: nineFive, o: nineFive), 'corrErrOrder');
    });
  });

  test('approved times replace the recorded ones; the rest stay', () {
    final inAt = DateTime.utc(2026, 12, 2, 5, 0);
    final outAt = DateTime.utc(2026, 12, 2, 12, 0);
    final plain = effectiveTimes(recordedIn: inAt, recordedOut: outAt);
    expect(plain.corrected, isFalse);
    expect(plain.worked, const Duration(hours: 7));

    final fixedIn = effectiveTimes(recordedIn: inAt, recordedOut: outAt, correctedIn: DateTime.utc(2026, 12, 2, 3, 35));
    expect(fixedIn.corrected, isTrue);
    expect(fixedIn.checkIn, DateTime.utc(2026, 12, 2, 3, 35));
    expect(fixedIn.checkOut, outAt);

    final forgotOut = effectiveTimes(recordedIn: inAt, correctedOut: outAt);
    expect(forgotOut.checkOut, outAt);
    expect(forgotOut.worked, const Duration(hours: 7));

    expect(const EffectiveTimes().worked, isNull);
    expect(effectiveTimes(recordedIn: outAt, recordedOut: inAt).worked, isNull);
  });
}
