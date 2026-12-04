/// Escalations: a problem passed UP the chain of command
/// Supervisor (VP Secretary / MNP) → Zonal Secretary → AD / BDO → Collector.
/// Pure logic, mirrored by the security rules (`escalations`).
library;

import 'roles.dart';

/// Who must act on an escalation right now. It can only move up.
enum EscalationLevel {
  supervisor('supervisor', 1),
  zonalSecretary('zonal_secretary', 2),
  officer('officer', 3),
  collector('collector', 4);

  const EscalationLevel(this.key, this.rank);
  final String key;
  final int rank;

  static EscalationLevel? fromKey(String? key) {
    for (final l in EscalationLevel.values) {
      if (l.key == key) return l;
    }
    return null;
  }

  /// The level an officer role handles (null for roles outside the chain).
  static EscalationLevel? forRole(Role? role) => switch (role) {
        Role.supervisor => EscalationLevel.supervisor,
        Role.zonalSecretary => EscalationLevel.zonalSecretary,
        Role.officer => EscalationLevel.officer,
        Role.collector => EscalationLevel.collector,
        _ => null,
      };
}

enum EscalationKind {
  overdueTask('overdue_task'),
  missedPhoto('missed_photo'),
  absent('absent'),
  attendanceFlag('attendance_flag'),
  safety('safety'),
  other('other');

  const EscalationKind(this.key);
  final String key;

  static EscalationKind? fromKey(String? key) {
    for (final k in EscalationKind.values) {
      if (k.key == key) return k;
    }
    return null;
  }
}

enum EscalationStatus {
  open,
  acknowledged,
  resolved,
  withdrawn;

  static EscalationStatus fromKey(String? key) {
    for (final s in EscalationStatus.values) {
      if (s.name == key) return s;
    }
    return EscalationStatus.open;
  }

  bool get isActive => this == EscalationStatus.open || this == EscalationStatus.acknowledged;
}

/// At most this many escalations per person per day (the id ends in 1..5).
const maxEscalationsPerDay = 5;

/// `escalations/{uid}_{yyyy-MM-dd}_{1..5}`.
String escalationId(String uid, String date, int n) => '${uid}_${date}_$n';

int? nextEscalationNumber(Iterable<String> takenIds, String uid, String date) {
  for (var n = 1; n <= maxEscalationsPerDay; n++) {
    if (!takenIds.contains(escalationId(uid, date, n))) return n;
  }
  return null;
}

/// Where a role stands in the chain when RAISING (field workers 0,
/// organisation admins and supervisors 1, up to the AD at 3). Null: this role
/// cannot raise (Collector, auditor, System administrator).
int? raiserRank(Role? role) => switch (role) {
      Role.worker => 0,
      Role.orgAdmin => 1,
      Role.supervisor => 1,
      Role.zonalSecretary => 2,
      Role.officer => 3,
      _ => null,
    };

bool canRaise(Role? role) => raiserRank(role) != null;

/// The levels [role] may send a new escalation to: strictly above itself.
List<EscalationLevel> levelsFor(Role? role) {
  final rank = raiserRank(role);
  if (rank == null) return const [];
  return [for (final l in EscalationLevel.values) if (l.rank > rank) l];
}

/// The levels an escalation at [current] may be passed on to.
List<EscalationLevel> forwardLevels(EscalationLevel current) =>
    [for (final l in EscalationLevel.values) if (l.rank > current.rank) l];

/// Whether [role] may act on an escalation sitting at [level]: the officer of
/// that level, or the Collector at any level.
bool canHandle(Role? role, EscalationLevel level) => role == Role.collector || EscalationLevel.forRole(role) == level;

enum EscalationAction { acknowledge, resolve, forward, withdraw }

/// What the signed-in person may do with an escalation (the menu of buttons).
Set<EscalationAction> allowedActions({
  required Role? viewer,
  required bool isRaiser,
  required EscalationStatus status,
  required EscalationLevel level,
}) {
  if (!status.isActive) return const {};
  if (isRaiser) return const {EscalationAction.withdraw};
  if (!canHandle(viewer, level)) return const {};
  return {
    if (status == EscalationStatus.open) EscalationAction.acknowledge,
    EscalationAction.resolve,
    if (forwardLevels(level).isNotEmpty) EscalationAction.forward,
  };
}

/// An issue the app noticed, ready to be raised with one tap.
class EscalationSuggestion {
  const EscalationSuggestion({
    required this.kind,
    required this.title,
    required this.refCollection,
    required this.refId,
    required this.areaPath,
  });

  final EscalationKind kind;
  final String title;
  final String refCollection;
  final String refId;
  final List<String> areaPath;
}

/// Tasks past their due date that are still not done. [todayKey] is the India
/// day key (yyyy-MM-dd); date keys compare correctly as text.
List<EscalationSuggestion> overdueTaskSuggestions(Iterable<Map<String, dynamic>> tasks, String todayKey) {
  const open = {'assigned', 'in_progress', 'rework'};
  final out = <EscalationSuggestion>[];
  for (final t in tasks) {
    final due = t['dueDate'];
    final id = t['id'];
    if (due is! String || id is! String || !open.contains(t['status']) || due.compareTo(todayKey) >= 0) continue;
    final path = ((t['areaPath'] as List?) ?? const []).whereType<String>().toList();
    if (path.isEmpty) continue;
    final name = ((t['title'] as String?) ?? 'Task').trim();
    final label = ' (due $due)';
    // The rules allow at most 120 characters.
    final head = name.length > 120 - label.length ? name.substring(0, 120 - label.length) : name;
    out.add(EscalationSuggestion(
      kind: EscalationKind.overdueTask,
      title: '$head$label',
      refCollection: 'tasks',
      refId: id,
      areaPath: path,
    ));
  }
  return out;
}
