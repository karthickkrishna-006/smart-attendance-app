import 'package:cloud_firestore/cloud_firestore.dart';

import '../domain/corrections.dart' show istDateKey;
import '../domain/escalation.dart';
import '../domain/roles.dart';
import 'scoped.dart';
import 'session_controller.dart';

/// Escalations (`escalations`): problems passed up Supervisor → Zonal
/// Secretary → AD → Collector. See firestore.rules.
class EscalationRepository {
  EscalationRepository(this.session, {FirebaseFirestore? db}) : db = db ?? FirebaseFirestore.instance;

  final SessionController session;
  final FirebaseFirestore db;

  String get _uid => session.user!.uid;
  String get _myName => (session.account?['displayName'] as String?) ?? '';
  CollectionReference<Map<String, dynamic>> get _col => db.collection('escalations');

  /// What this person may read (exactly the queries the rules accept): what
  /// waits at THEIR level in their areas, what their organisation raised, the
  /// whole district for the Collector and auditors, and always what they
  /// raised themselves.
  List<Query<Map<String, dynamic>>> queries() {
    final mine = _col.where('raisedBy', isEqualTo: _uid);
    final a = session.current;
    switch (session.role) {
      case Role.collector:
      case Role.auditor:
        return [_col];
      case Role.officer:
      case Role.zonalSecretary:
      case Role.supervisor:
        final level = EscalationLevel.forRole(session.role)!.key;
        return [
          for (final id in a?.areaIds ?? const <String>[]) _col.where('areaPath', arrayContains: id).where('level', isEqualTo: level),
          mine,
        ];
      case Role.orgAdmin:
        final org = a?.orgId;
        return [if (org != null) _col.where('orgId', isEqualTo: org), mine];
      default:
        return [mine];
    }
  }

  Stream<List<Map<String, dynamic>>> watch() => watchMerged(queries(), sort: newestFirst('createdAt'));

  /// Raises a new escalation to [level]. Returns an error text key or null.
  /// [suggestion] points at a record; without one it is about the raiser's
  /// own home area.
  Future<String?> raise({
    required EscalationKind kind,
    required EscalationLevel level,
    required String title,
    required String note,
    EscalationSuggestion? suggestion,
  }) async {
    final role = session.role;
    if (role == null || !levelsFor(role).contains(level)) return 'escErrLevel';
    final t = title.trim();
    if (t.isEmpty || t.length > 120 || note.trim().length > 500) return 'escErrText';
    final areaPath = suggestion?.areaPath ?? session.homePath;
    if (areaPath.isEmpty && level != EscalationLevel.collector) return 'escErrNoArea';

    final today = istDateKey(DateTime.now());
    final mine = await _col.where('raisedBy', isEqualTo: _uid).get();
    final n = nextEscalationNumber(mine.docs.map((d) => d.id), _uid, today);
    if (n == null) return 'escErrTooMany';

    await _col.doc(escalationId(_uid, today, n)).set({
      'kind': kind.key,
      'title': t,
      'note': note.trim(),
      'areaPath': areaPath,
      'orgId': session.current?.orgId,
      'refCollection': suggestion?.refCollection,
      'refId': suggestion?.refId,
      'level': level.key,
      'status': 'open',
      'date': today,
      'raisedBy': _uid,
      'raisedByName': _myName,
      'raisedByRole': role.key,
      'createdAt': FieldValue.serverTimestamp(),
      'updatedAt': FieldValue.serverTimestamp(),
    });
    return null;
  }

  Map<String, dynamic> get _handler => {
        'updatedAt': FieldValue.serverTimestamp(),
        'handledBy': _uid,
        'handledByName': _myName,
      };

  Future<void> acknowledge(String id) => _col.doc(id).update({..._handler, 'status': 'acknowledged'});

  Future<void> resolve(String id, String note) =>
      _col.doc(id).update({..._handler, 'status': 'resolved', 'handlerNote': note.trim(), 'resolvedAt': FieldValue.serverTimestamp()});

  Future<void> forward(String id, EscalationLevel to, String note) =>
      _col.doc(id).update({..._handler, 'status': 'open', 'level': to.key, 'handlerNote': note.trim()});

  Future<void> withdraw(String id) => _col.doc(id).update({'status': 'withdrawn', 'updatedAt': FieldValue.serverTimestamp()});
}
