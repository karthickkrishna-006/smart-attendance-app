import 'package:field_monitor/domain/escalation.dart';
import 'package:field_monitor/domain/roles.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('levels rise Supervisor → Zonal Secretary → AD → Collector', () {
    final ranks = [for (final l in EscalationLevel.values) l.rank];
    expect(ranks, [1, 2, 3, 4]);
    expect(EscalationLevel.forRole(Role.supervisor), EscalationLevel.supervisor);
    expect(EscalationLevel.forRole(Role.zonalSecretary), EscalationLevel.zonalSecretary);
    expect(EscalationLevel.forRole(Role.officer), EscalationLevel.officer);
    expect(EscalationLevel.forRole(Role.collector), EscalationLevel.collector);
    expect(EscalationLevel.forRole(Role.worker), isNull);
    expect(EscalationLevel.forRole(Role.sysAdmin), isNull);
  });

  test('each role raises only upwards; the Collector, auditors and the System administrator do not raise', () {
    expect(levelsFor(Role.worker), EscalationLevel.values);
    expect(levelsFor(Role.supervisor), [EscalationLevel.zonalSecretary, EscalationLevel.officer, EscalationLevel.collector]);
    expect(levelsFor(Role.orgAdmin), [EscalationLevel.zonalSecretary, EscalationLevel.officer, EscalationLevel.collector]);
    expect(levelsFor(Role.zonalSecretary), [EscalationLevel.officer, EscalationLevel.collector]);
    expect(levelsFor(Role.officer), [EscalationLevel.collector]);
    for (final r in [Role.collector, Role.auditor, Role.sysAdmin]) {
      expect(canRaise(r), isFalse, reason: '$r');
      expect(levelsFor(r), isEmpty, reason: '$r');
    }
  });

  test('passing on goes strictly upwards', () {
    expect(forwardLevels(EscalationLevel.supervisor), [EscalationLevel.zonalSecretary, EscalationLevel.officer, EscalationLevel.collector]);
    expect(forwardLevels(EscalationLevel.officer), [EscalationLevel.collector]);
    expect(forwardLevels(EscalationLevel.collector), isEmpty);
  });

  test('who may handle an escalation', () {
    expect(canHandle(Role.supervisor, EscalationLevel.supervisor), isTrue);
    expect(canHandle(Role.supervisor, EscalationLevel.zonalSecretary), isFalse);
    expect(canHandle(Role.zonalSecretary, EscalationLevel.supervisor), isFalse);
    expect(canHandle(Role.officer, EscalationLevel.officer), isTrue);
    expect(canHandle(Role.collector, EscalationLevel.supervisor), isTrue);
    expect(canHandle(Role.worker, EscalationLevel.supervisor), isFalse);
    expect(canHandle(Role.orgAdmin, EscalationLevel.officer), isFalse);
    expect(canHandle(null, EscalationLevel.officer), isFalse);
  });

  test('the buttons a person sees', () {
    Set<EscalationAction> a(Role r, {bool raiser = false, EscalationStatus s = EscalationStatus.open, EscalationLevel l = EscalationLevel.supervisor}) =>
        allowedActions(viewer: r, isRaiser: raiser, status: s, level: l);

    expect(a(Role.supervisor), {EscalationAction.acknowledge, EscalationAction.resolve, EscalationAction.forward});
    expect(a(Role.supervisor, s: EscalationStatus.acknowledged), {EscalationAction.resolve, EscalationAction.forward});
    expect(a(Role.worker, raiser: true), {EscalationAction.withdraw});
    // A raiser never handles their own, even when they hold the level.
    expect(a(Role.supervisor, raiser: true), {EscalationAction.withdraw});
    expect(a(Role.zonalSecretary), isEmpty);
    expect(a(Role.supervisor, s: EscalationStatus.resolved), isEmpty);
    expect(a(Role.worker, raiser: true, s: EscalationStatus.withdrawn), isEmpty);
    // The Collector can resolve but has nowhere higher to send it.
    expect(a(Role.collector, l: EscalationLevel.collector), {EscalationAction.acknowledge, EscalationAction.resolve});
    expect(a(Role.collector), {EscalationAction.acknowledge, EscalationAction.resolve, EscalationAction.forward});
  });

  test('at most five a day, numbered 1 to 5', () {
    expect(escalationId('u1', '2026-12-03', 5), 'u1_2026-12-03_5');
    expect(nextEscalationNumber(const [], 'u1', '2026-12-03'), 1);
    final all = [for (var n = 1; n <= 5; n++) escalationId('u1', '2026-12-03', n)];
    expect(nextEscalationNumber(all, 'u1', '2026-12-03'), isNull);
    expect(nextEscalationNumber(all.sublist(1), 'u1', '2026-12-03'), 1);
  });

  test('overdue tasks become suggestions; done, future and area-less ones do not', () {
    final tasks = <Map<String, dynamic>>[
      {'id': 't1', 'title': 'Sweep Sri Ram Nagar', 'dueDate': '2026-12-01', 'status': 'assigned', 'areaPath': ['d1', 'b1']},
      {'id': 't2', 'title': 'Clean tank', 'dueDate': '2026-12-02', 'status': 'rework', 'areaPath': ['d1', 'b1']},
      {'id': 't3', 'title': 'Due today', 'dueDate': '2026-12-03', 'status': 'assigned', 'areaPath': ['d1', 'b1']},
      {'id': 't4', 'title': 'Done', 'dueDate': '2026-11-01', 'status': 'approved', 'areaPath': ['d1', 'b1']},
      {'id': 't5', 'title': 'Submitted', 'dueDate': '2026-11-01', 'status': 'submitted', 'areaPath': ['d1', 'b1']},
      {'id': 't6', 'title': 'No area', 'dueDate': '2026-11-01', 'status': 'assigned', 'areaPath': <String>[]},
      {'title': 'No id', 'dueDate': '2026-11-01', 'status': 'assigned', 'areaPath': ['d1']},
    ];
    final s = overdueTaskSuggestions(tasks, '2026-12-03');
    expect([for (final x in s) x.refId], ['t1', 't2']);
    expect(s.first.kind, EscalationKind.overdueTask);
    expect(s.first.refCollection, 'tasks');
    expect(s.first.title, 'Sweep Sri Ram Nagar (due 2026-12-01)');
    expect(s.first.areaPath, ['d1', 'b1']);
  });

  test('a very long task title still fits the 120-character limit', () {
    final s = overdueTaskSuggestions([
      {'id': 't1', 'title': 'x' * 300, 'dueDate': '2026-11-01', 'status': 'assigned', 'areaPath': ['d1']},
    ], '2026-12-03');
    expect(s.single.title.length, lessThanOrEqualTo(120));
    expect(s.single.title.endsWith('(due 2026-11-01)'), isTrue);
  });
}
