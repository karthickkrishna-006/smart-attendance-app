import 'package:cloud_firestore/cloud_firestore.dart';

import '../domain/corrections.dart';
import 'scoped.dart';
import 'session_controller.dart';

/// Attendance corrections (`correctionRequests`): the person asks, an officer
/// or Zonal Secretary of the area decides. See firestore.rules.
class CorrectionRepository {
  CorrectionRepository(this.session, {FirebaseFirestore? db}) : db = db ?? FirebaseFirestore.instance;

  final SessionController session;
  final FirebaseFirestore db;

  String get _uid => session.user!.uid;
  String get _myName => (session.account?['displayName'] as String?) ?? '';

  /// My own requests, newest first.
  Stream<List<Map<String, dynamic>>> watchMine() => db
      .collection('correctionRequests')
      .where('uid', isEqualTo: _uid)
      .snapshots()
      .map((s) => s.docs.map((d) => {...d.data(), 'id': d.id}).toList()..sort(newestFirst('createdAt')));

  /// Requests an officer may see (their scope), newest first.
  Stream<List<Map<String, dynamic>>> watchInScope() =>
      watchMerged(scopedQueries(session, 'correctionRequests'), sort: newestFirst('createdAt'));

  /// Sends a request for [date]. Returns an error text key, or null when sent.
  Future<String?> submit({
    required CorrectionKind kind,
    required String date,
    required String reason,
    DateTime? checkIn,
    DateTime? checkOut,
  }) async {
    final now = DateTime.now();
    final problem = validateCorrection(kind: kind, date: date, reason: reason, now: now, checkIn: checkIn, checkOut: checkOut);
    if (problem != null) return problem;

    final mine = await db.collection('correctionRequests').where('uid', isEqualTo: _uid).get();
    final n = nextCorrectionNumber(mine.docs.map((d) => d.id), _uid, date);
    if (n == null) return 'corrErrTooMany';

    // Same area as that day's attendance record; otherwise the home area.
    final day = await db.doc('attendanceSessions/${_uid}_$date').get();
    final dayPath = ((day.data()?['areaPath'] as List?) ?? const []).whereType<String>().toList();
    final areaPath = day.exists ? dayPath : session.homePath;

    await db.doc('correctionRequests/${correctionId(_uid, date, n)}').set({
      'uid': _uid,
      'workerName': _myName,
      'role': session.role!.key,
      'designation': session.current?.designation,
      'date': date,
      'orgId': session.current?.orgId,
      'areaPath': areaPath,
      'kind': kind.key,
      'reason': reason.trim(),
      'requestedCheckIn': checkIn == null ? null : Timestamp.fromDate(checkIn),
      'requestedCheckOut': checkOut == null ? null : Timestamp.fromDate(checkOut),
      'status': 'pending',
      'createdAt': FieldValue.serverTimestamp(),
    });
    return null;
  }

  Future<void> withdraw(String id) => db.doc('correctionRequests/$id').update({
        'status': 'withdrawn',
        'withdrawnAt': FieldValue.serverTimestamp(),
      });

  /// Approve or reject (officer / Zonal Secretary). Approving also stamps the
  /// agreed times on that day's attendance record, in the same batch, when
  /// the record exists; the original check-in is never edited. A rejection
  /// needs a reason.
  Future<void> decide(Map<String, dynamic> request, {required bool approve, String note = ''}) async {
    final id = request['id'] as String;
    final batch = db.batch();
    batch.update(db.doc('correctionRequests/$id'), {
      'status': approve ? 'approved' : 'rejected',
      'reviewNote': note.trim(),
      'reviewedBy': _uid,
      'reviewedByName': _myName,
      'reviewedAt': FieldValue.serverTimestamp(),
    });
    if (approve) {
      final sessionRef = db.doc('attendanceSessions/${request['uid']}_${request['date']}');
      final day = await sessionRef.get();
      if (day.exists && day.data()?['correction'] == null) {
        batch.update(sessionRef, {
          'correction': {
            'requestId': id,
            'checkInAt': request['requestedCheckIn'],
            'checkOutAt': request['requestedCheckOut'],
            'approvedBy': _uid,
            'approvedAt': FieldValue.serverTimestamp(),
          },
          'updatedAt': FieldValue.serverTimestamp(),
        });
      }
    }
    await batch.commit();
  }
}
