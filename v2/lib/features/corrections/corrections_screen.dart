import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';

import '../../app/strings.dart';
import '../../app/theme.dart';
import '../../app/ui.dart';
import '../../data/correction_repository.dart';
import '../../data/session_controller.dart';
import '../../domain/corrections.dart';
import '../../domain/policy.dart';

/// HH:mm in India time of a stored time.
String _clock(Object? t) {
  if (t is! Timestamp) return '–';
  final d = t.toDate().toUtc().add(const Duration(hours: 5, minutes: 30));
  return '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';
}

/// The instant of [t] (a clock time in India) on the day [date] (yyyy-MM-dd).
DateTime _istInstant(String date, TimeOfDay t) {
  final p = date.split('-').map(int.parse).toList();
  return DateTime.utc(p[0], p[1], p[2], t.hour, t.minute).subtract(const Duration(hours: 5, minutes: 30));
}

Color _statusColor(String? status) => switch (status) {
      'approved' => AppColors.success,
      'rejected' => AppColors.danger,
      'withdrawn' => AppColors.muted,
      _ => AppColors.turmeric,
    };

/// Attendance corrections. Field workers and supervisors ask for a fix to
/// their own last 7 days; officers and Zonal Secretaries approve or reject
/// the requests of their area. The security rules enforce all of it.
class CorrectionsScreen extends StatefulWidget {
  const CorrectionsScreen({super.key, required this.session});
  final SessionController session;
  @override
  State<CorrectionsScreen> createState() => _CorrectionsScreenState();
}

class _CorrectionsScreenState extends State<CorrectionsScreen> {
  late final repo = CorrectionRepository(widget.session);
  late final Stream<List<Map<String, dynamic>>> _mine = repo.watchMine();
  late final Stream<List<Map<String, dynamic>>> _review = repo.watchInScope();

  bool get _canRequest => widget.session.policy.can(widget.session.role!, Capability.requestAttendanceCorrection);
  bool get _canReview => widget.session.policy.can(widget.session.role!, Capability.approveAttendanceCorrection);

  Future<void> _newRequest() async {
    final sent = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(c).viewInsets.bottom),
        child: _CorrectionForm(repo: repo),
      ),
    );
    if (sent == true && mounted) showToast(Strings.of(context).t('corrSent'), kind: ToastKind.success);
  }

  Future<void> _withdraw(Map<String, dynamic> r) async {
    try {
      await repo.withdraw(r['id'] as String);
    } catch (e) {
      showToast('$e', kind: ToastKind.error);
    }
  }

  void _open(Map<String, dynamic> r) {
    final s = Strings.of(context);
    final pending = r['status'] == 'pending';
    final mine = r['uid'] == widget.session.user?.uid;
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(c).viewInsets.bottom),
        child: _ReviewSheet(
          request: r,
          canDecide: _canReview && pending && !mine,
          onDecide: (approve, note) async {
            try {
              await repo.decide(r, approve: approve, note: note);
              if (c.mounted) Navigator.pop(c);
              showToast(s.t('corrDecided'), kind: ToastKind.success);
            } catch (e) {
              showToast('$e', kind: ToastKind.error);
            }
          },
        ),
      ),
    );
  }

  Widget _tile(Map<String, dynamic> r, Strings s, {required bool showName, bool withdrawable = false}) {
    final status = r['status'] as String?;
    return ListTile(
      onTap: () => _open(r),
      title: Text('${showName ? '${r['workerName'] ?? ''} · ' : ''}${r['date']} · ${s.t('corrKind_${r['kind']}')}'),
      subtitle: Text('${r['reason'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis),
      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
        if (withdrawable && status == 'pending')
          IconButton(tooltip: s.t('corrWithdraw'), icon: const Icon(Icons.undo), onPressed: () => _withdraw(r)),
        Text(s.t('corrSt_$status'), style: TextStyle(color: _statusColor(status), fontWeight: FontWeight.w700)),
      ]),
    );
  }

  Widget _section(String title, Stream<List<Map<String, dynamic>>> stream, Strings s, {required bool showName, bool withdrawable = false}) {
    return StreamBuilder<List<Map<String, dynamic>>>(
      stream: stream,
      builder: (context, snap) {
        final list = snap.data;
        return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 18, 4, 8),
            child: Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: AppColors.ink)),
          ),
          if (snap.hasError)
            Text('${snap.error}', style: const TextStyle(color: AppColors.danger))
          else if (list == null)
            const LinearProgressIndicator()
          else if (list.isEmpty)
            Padding(padding: const EdgeInsets.all(20), child: Text(s.t('corrNone'), textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)))
          else
            Card(child: Column(children: [for (final r in list) _tile(r, s, showName: showName, withdrawable: withdrawable)])),
        ]);
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    return ListView(padding: const EdgeInsets.fromLTRB(16, 16, 16, 32), children: [
      Text(s.t('corrections'), style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800, color: AppColors.ink)),
      if (_canRequest) ...[
        const SizedBox(height: 12),
        FilledButton.icon(onPressed: _newRequest, icon: const Icon(Icons.edit_calendar_outlined), label: Text(s.t('corrNew'))),
        _section(s.t('corrMine'), _mine, s, showName: false, withdrawable: true),
      ],
      if (_canReview) _section(s.t('corrReview'), _review, s, showName: true),
    ]);
  }
}

class _CorrectionForm extends StatefulWidget {
  const _CorrectionForm({required this.repo});
  final CorrectionRepository repo;
  @override
  State<_CorrectionForm> createState() => _CorrectionFormState();
}

class _CorrectionFormState extends State<_CorrectionForm> {
  final _reason = TextEditingController();
  late final List<String> _dates = correctionDates(DateTime.now());
  late String _date = _dates.first;
  CorrectionKind _kind = CorrectionKind.missedCheckIn;
  TimeOfDay? _in;
  TimeOfDay? _out;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  bool get _needsIn => _kind == CorrectionKind.missedCheckIn || _kind == CorrectionKind.wrongTime;
  bool get _needsOut => _kind == CorrectionKind.missedCheckOut || _kind == CorrectionKind.wrongTime;

  Future<void> _pick(bool checkIn) async {
    final t = await showTimePicker(context: context, initialTime: (checkIn ? _in : _out) ?? const TimeOfDay(hour: 9, minute: 0));
    if (t == null) return;
    setState(() => checkIn ? _in = t : _out = t);
  }

  Future<void> _send() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final problem = await widget.repo.submit(
        kind: _kind,
        date: _date,
        reason: _reason.text,
        checkIn: _needsIn && _in != null ? _istInstant(_date, _in!) : null,
        checkOut: _needsOut && _out != null ? _istInstant(_date, _out!) : null,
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
        Text(s.t('corrNew'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
        const SizedBox(height: 14),
        DropdownButtonFormField<String>(
          value: _date,
          isExpanded: true,
          decoration: InputDecoration(labelText: s.t('corrDate')),
          items: [for (final d in _dates) DropdownMenuItem(value: d, child: Text(d))],
          onChanged: (v) => setState(() => _date = v ?? _date),
        ),
        const SizedBox(height: 12),
        DropdownButtonFormField<CorrectionKind>(
          value: _kind,
          isExpanded: true,
          decoration: InputDecoration(labelText: s.t('corrKind')),
          items: [for (final k in CorrectionKind.values) DropdownMenuItem(value: k, child: Text(s.t('corrKind_${k.key}')))],
          onChanged: (v) => setState(() => _kind = v ?? _kind),
        ),
        if (_needsIn) ...[
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () => _pick(true),
            icon: const Icon(Icons.login),
            label: Text('${s.t('corrCheckInTime')}: ${_in?.format(context) ?? s.t('corrPickTime')}'),
          ),
        ],
        if (_needsOut) ...[
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () => _pick(false),
            icon: const Icon(Icons.logout),
            label: Text('${s.t('corrCheckOutTime')}: ${_out?.format(context) ?? s.t('corrPickTime')}'),
          ),
        ],
        const SizedBox(height: 12),
        TextField(
          controller: _reason,
          minLines: 2,
          maxLines: 4,
          maxLength: maxReasonLength,
          decoration: InputDecoration(labelText: s.t('corrReason')),
        ),
        if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_error!, style: const TextStyle(color: AppColors.danger))),
        FilledButton(onPressed: _busy ? null : _send, child: Text(s.t('corrSend'))),
      ]),
    );
  }
}

class _ReviewSheet extends StatefulWidget {
  const _ReviewSheet({required this.request, required this.canDecide, required this.onDecide});
  final Map<String, dynamic> request;
  final bool canDecide;
  final Future<void> Function(bool approve, String note) onDecide;
  @override
  State<_ReviewSheet> createState() => _ReviewSheetState();
}

class _ReviewSheetState extends State<_ReviewSheet> {
  final _note = TextEditingController();
  bool _busy = false;
  bool _rejecting = false;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<void> _go(bool approve) async {
    setState(() => _busy = true);
    try {
      await widget.onDecide(approve, _note.text);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    final r = widget.request;
    final status = r['status'] as String?;
    final note = (r['reviewNote'] as String?) ?? '';
    return SafeArea(
      child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(20, 0, 20, 20), children: [
        Text('${r['workerName'] ?? ''} · ${r['date']}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(s.t('corrKind_${r['kind']}'), style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 12),
        Text('${r['reason'] ?? ''}', style: const TextStyle(fontSize: 16)),
        const SizedBox(height: 12),
        if (r['requestedCheckIn'] != null) Text('${s.t('corrCheckInTime')}: ${_clock(r['requestedCheckIn'])}'),
        if (r['requestedCheckOut'] != null) Text('${s.t('corrCheckOutTime')}: ${_clock(r['requestedCheckOut'])}'),
        const SizedBox(height: 8),
        Text(s.t('corrSt_$status'), style: TextStyle(color: _statusColor(status), fontWeight: FontWeight.w700)),
        if (note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(note)),
        if (widget.canDecide) ...[
          const SizedBox(height: 16),
          if (_rejecting)
            TextField(controller: _note, minLines: 1, maxLines: 3, maxLength: 500, decoration: InputDecoration(labelText: s.t('corrRejectReason'))),
          if (!_rejecting)
            FilledButton.icon(onPressed: _busy ? null : () => _go(true), icon: const Icon(Icons.check), label: Text(s.t('corrApprove'))),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger),
            onPressed: _busy
                ? null
                : () {
                    if (!_rejecting) {
                      setState(() => _rejecting = true);
                    } else if (_note.text.trim().isNotEmpty) {
                      _go(false);
                    }
                  },
            icon: const Icon(Icons.close),
            label: Text(s.t('corrReject')),
          ),
        ],
      ]),
    );
  }
}
