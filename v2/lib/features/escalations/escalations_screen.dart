import 'package:flutter/material.dart';

import '../../app/strings.dart';
import '../../app/theme.dart';
import '../../app/ui.dart';
import '../../data/escalation_repository.dart';
import '../../data/scoped.dart';
import '../../data/session_controller.dart';
import '../../data/work_repository.dart';
import '../../domain/corrections.dart' show istDateKey;
import '../../domain/escalation.dart';

Color _statusColor(String? status) => switch (status) {
      'resolved' => AppColors.success,
      'withdrawn' => AppColors.muted,
      'acknowledged' => AppColors.indigo,
      _ => AppColors.turmeric,
    };

/// Escalations: raise a problem up the chain (Supervisor → Zonal Secretary →
/// AD / BDO → Collector) and handle what reaches your level. The security
/// rules enforce who may raise, see and act.
class EscalationsScreen extends StatefulWidget {
  const EscalationsScreen({super.key, required this.session});
  final SessionController session;
  @override
  State<EscalationsScreen> createState() => _EscalationsScreenState();
}

class _EscalationsScreenState extends State<EscalationsScreen> {
  late final repo = EscalationRepository(widget.session);
  late final Stream<List<Map<String, dynamic>>> _stream = repo.watch();
  late final Stream<List<Map<String, dynamic>>> _tasks = WorkRepository(widget.session).watchTasks();

  bool get _canRaise => canRaise(widget.session.role);

  Future<void> _guard(Future<void> Function() action) async {
    try {
      await action();
      if (mounted) showToast(Strings.of(context).t('escDone'), kind: ToastKind.success);
    } catch (e) {
      showToast('$e', kind: ToastKind.error);
    }
  }

  Future<void> _raise({EscalationSuggestion? suggestion}) async {
    final sent = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(c).viewInsets.bottom),
        child: _RaiseForm(repo: repo, suggestion: suggestion),
      ),
    );
    if (sent == true && mounted) showToast(Strings.of(context).t('escRaised'), kind: ToastKind.success);
  }

  void _open(Map<String, dynamic> e) {
    final level = EscalationLevel.fromKey(e['level'] as String?) ?? EscalationLevel.supervisor;
    final actions = allowedActions(
      viewer: widget.session.role,
      isRaiser: e['raisedBy'] == widget.session.user?.uid,
      status: EscalationStatus.fromKey(e['status'] as String?),
      level: level,
    );
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(c).viewInsets.bottom),
        child: _DetailSheet(
          escalation: e,
          level: level,
          actions: actions,
          onAction: (action, note, to) async {
            Navigator.pop(c);
            final id = e['id'] as String;
            await _guard(() => switch (action) {
                  EscalationAction.acknowledge => repo.acknowledge(id),
                  EscalationAction.resolve => repo.resolve(id, note),
                  EscalationAction.forward => repo.forward(id, to ?? level, note),
                  EscalationAction.withdraw => repo.withdraw(id),
                });
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    final uid = widget.session.user?.uid;
    final today = istDateKey(DateTime.now());
    return ListView(padding: const EdgeInsets.fromLTRB(16, 16, 16, 32), children: [
      Text(s.t('escalations'), style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800, color: AppColors.ink)),
      if (scopeProblem(widget.session) != null) NoticeCard(text: scopeProblem(widget.session)!),
      if (_canRaise) ...[
        const SizedBox(height: 12),
        FilledButton.icon(onPressed: () => _raise(), icon: const Icon(Icons.outbound_outlined), label: Text(s.t('escNew'))),
        StreamBuilder<List<Map<String, dynamic>>>(
          stream: _tasks,
          builder: (context, snap) {
            final list = overdueTaskSuggestions(snap.data ?? const [], today);
            if (list.isEmpty) return const SizedBox.shrink();
            return Padding(
              padding: const EdgeInsets.only(top: 14),
              child: Card(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                    child: Text(s.t('escSuggested'), style: const TextStyle(fontWeight: FontWeight.w700)),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 2, 16, 4),
                    child: Text(s.t('escSuggestedBody'), style: const TextStyle(color: AppColors.muted, fontSize: 13)),
                  ),
                  for (final x in list.take(5))
                    ListTile(
                      dense: true,
                      leading: const Icon(Icons.assignment_late_outlined, color: AppColors.turmeric),
                      title: Text(x.title),
                      onTap: () => _raise(suggestion: x),
                    ),
                ]),
              ),
            );
          },
        ),
      ],
      StreamBuilder<List<Map<String, dynamic>>>(
        stream: _stream,
        builder: (context, snap) {
          final all = snap.data;
          if (snap.hasError) return Padding(padding: const EdgeInsets.only(top: 16), child: Text('${snap.error}', style: const TextStyle(color: AppColors.danger)));
          if (all == null) return const Padding(padding: EdgeInsets.only(top: 16), child: LinearProgressIndicator());
          final mine = all.where((e) => e['raisedBy'] == uid).toList();
          final waiting = all.where((e) => e['raisedBy'] != uid).toList();
          Widget block(String title, List<Map<String, dynamic>> list) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(4, 18, 4, 8),
                  child: Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: AppColors.ink)),
                ),
                if (list.isEmpty)
                  Padding(padding: const EdgeInsets.all(20), child: Text(s.t('escNone'), textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)))
                else
                  Card(
                    child: Column(children: [
                      for (final e in list)
                        ListTile(
                          onTap: () => _open(e),
                          title: Text('${e['title']}'),
                          subtitle: Text('${s.t('escKind_${e['kind']}')} · ${s.t('escLevel_${e['level']}')}'
                              '${e['raisedBy'] == uid ? '' : ' · ${s.t('escFrom', {'name': '${e['raisedByName'] ?? ''}'})}'}'),
                          trailing: Text(s.t('escSt_${e['status']}'), style: TextStyle(color: _statusColor(e['status'] as String?), fontWeight: FontWeight.w700)),
                        ),
                    ]),
                  ),
              ]);
          return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (waiting.isNotEmpty || !_canRaise) block(s.t('escWaiting'), waiting),
            if (_canRaise) block(s.t('escMine'), mine),
          ]);
        },
      ),
    ]);
  }
}

class _RaiseForm extends StatefulWidget {
  const _RaiseForm({required this.repo, this.suggestion});
  final EscalationRepository repo;
  final EscalationSuggestion? suggestion;
  @override
  State<_RaiseForm> createState() => _RaiseFormState();
}

class _RaiseFormState extends State<_RaiseForm> {
  late final _title = TextEditingController(text: widget.suggestion?.title ?? '');
  final _note = TextEditingController();
  late EscalationKind _kind = widget.suggestion?.kind ?? EscalationKind.other;
  late final List<EscalationLevel> _levels = levelsFor(widget.repo.session.role);
  late EscalationLevel _level = _levels.first;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _title.dispose();
    _note.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final problem = await widget.repo.raise(
        kind: _kind,
        level: _level,
        title: _title.text,
        note: _note.text,
        suggestion: widget.suggestion,
      );
      if (!mounted) return;
      if (problem != null) {
        setState(() => _error = Strings.of(context).t(problem));
      } else {
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    return SafeArea(
      child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(20, 0, 20, 20), children: [
        Text(s.t('escNew'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
        const SizedBox(height: 14),
        DropdownButtonFormField<EscalationKind>(
          value: _kind,
          isExpanded: true,
          items: [for (final k in EscalationKind.values) DropdownMenuItem(value: k, child: Text(s.t('escKind_${k.key}')))],
          onChanged: (v) => setState(() => _kind = v ?? _kind),
        ),
        const SizedBox(height: 12),
        DropdownButtonFormField<EscalationLevel>(
          value: _level,
          isExpanded: true,
          decoration: InputDecoration(labelText: s.t('escSendTo')),
          items: [for (final l in _levels) DropdownMenuItem(value: l, child: Text(s.t('escLevel_${l.key}'), overflow: TextOverflow.ellipsis))],
          onChanged: (v) => setState(() => _level = v ?? _level),
        ),
        const SizedBox(height: 12),
        TextField(controller: _title, maxLength: 120, decoration: InputDecoration(labelText: s.t('escTitle'))),
        TextField(controller: _note, minLines: 2, maxLines: 4, maxLength: 500, decoration: InputDecoration(labelText: s.t('escNote'))),
        if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_error!, style: const TextStyle(color: AppColors.danger))),
        FilledButton(onPressed: _busy ? null : _send, child: Text(s.t('escRaise'))),
      ]),
    );
  }
}

class _DetailSheet extends StatefulWidget {
  const _DetailSheet({required this.escalation, required this.level, required this.actions, required this.onAction});
  final Map<String, dynamic> escalation;
  final EscalationLevel level;
  final Set<EscalationAction> actions;
  final void Function(EscalationAction action, String note, EscalationLevel? to) onAction;
  @override
  State<_DetailSheet> createState() => _DetailSheetState();
}

class _DetailSheetState extends State<_DetailSheet> {
  final _note = TextEditingController();
  EscalationAction? _asking;
  late EscalationLevel _to = forwardLevels(widget.level).isEmpty ? widget.level : forwardLevels(widget.level).first;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    final e = widget.escalation;
    final handler = (e['handledByName'] as String?) ?? '';
    final handlerNote = (e['handlerNote'] as String?) ?? '';
    final a = widget.actions;
    return SafeArea(
      child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(20, 0, 20, 20), children: [
        Text('${e['title']}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text('${s.t('escKind_${e['kind']}')} · ${s.t('escLevel_${e['level']}')} · ${e['date'] ?? ''}', style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 8),
        Text(s.t('escFrom', {'name': '${e['raisedByName'] ?? ''}'})),
        if (('${e['note'] ?? ''}').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${e['note']}', style: const TextStyle(fontSize: 16))),
        const SizedBox(height: 8),
        Text(s.t('escSt_${e['status']}'), style: TextStyle(color: _statusColor(e['status'] as String?), fontWeight: FontWeight.w700)),
        if (handler.isNotEmpty) Text(s.t('escHandled', {'name': handler})),
        if (handlerNote.isNotEmpty) Text(handlerNote),
        const SizedBox(height: 14),
        if (_asking != null) ...[
          if (_asking == EscalationAction.forward)
            DropdownButtonFormField<EscalationLevel>(
              value: _to,
              isExpanded: true,
              decoration: InputDecoration(labelText: s.t('escSendTo')),
              items: [for (final l in forwardLevels(widget.level)) DropdownMenuItem(value: l, child: Text(s.t('escLevel_${l.key}'), overflow: TextOverflow.ellipsis))],
              onChanged: (v) => setState(() => _to = v ?? _to),
            ),
          TextField(controller: _note, minLines: 2, maxLines: 4, maxLength: 500, decoration: InputDecoration(labelText: s.t('escNoteNeeded'))),
          FilledButton(
            onPressed: () {
              if (_note.text.trim().isEmpty) return;
              widget.onAction(_asking!, _note.text, _asking == EscalationAction.forward ? _to : null);
            },
            child: Text(_asking == EscalationAction.forward ? s.t('escForward') : s.t('escResolve')),
          ),
        ] else ...[
          if (a.contains(EscalationAction.acknowledge))
            FilledButton.icon(
              onPressed: () => widget.onAction(EscalationAction.acknowledge, '', null),
              icon: const Icon(Icons.visibility_outlined),
              label: Text(s.t('escAck')),
            ),
          if (a.contains(EscalationAction.resolve)) ...[
            const SizedBox(height: 8),
            FilledButton.icon(
              style: FilledButton.styleFrom(backgroundColor: AppColors.success),
              onPressed: () => setState(() => _asking = EscalationAction.resolve),
              icon: const Icon(Icons.check),
              label: Text(s.t('escResolve')),
            ),
          ],
          if (a.contains(EscalationAction.forward)) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: () => setState(() => _asking = EscalationAction.forward),
              icon: const Icon(Icons.arrow_upward),
              label: Text(s.t('escForward')),
            ),
          ],
          if (a.contains(EscalationAction.withdraw))
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger),
              onPressed: () => widget.onAction(EscalationAction.withdraw, '', null),
              icon: const Icon(Icons.undo),
              label: Text(s.t('corrWithdraw')),
            ),
        ],
      ]),
    );
  }
}
