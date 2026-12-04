import 'package:flutter/material.dart';

import '../../app/theme.dart';
import '../../app/ui.dart';
import '../../data/directory.dart';
import '../../data/session_controller.dart';
import '../../domain/designations.dart';
import '../../domain/phone.dart';
import '../../domain/session.dart' show emailKey;
import '../../domain/roles.dart';
import 'bulk_import_screen.dart';
import 'scope_picker.dart';
import 'setup_screen.dart' show runWrite;

/// Add people in advance by their sign-in e-mail. When they first sign in they
/// get exactly this role and area at once: no approval step.
/// System administrators add anyone; organisation administrators add field
/// workers to their own organisation (the security rules enforce both).
class PeopleScreen extends StatefulWidget {
  const PeopleScreen({super.key, required this.session});
  final SessionController session;

  @override
  State<PeopleScreen> createState() => _PeopleScreenState();
}

class _PeopleScreenState extends State<PeopleScreen> {
  SessionController get session => widget.session;
  final _q = TextEditingController();

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  bool get _isOrgAdmin => session.role == Role.orgAdmin;
  String? get _myOrg => session.current?.orgId;

  Future<void> _add(BuildContext context, Directory dir) async {
    final email = TextEditingController();
    final name = TextEditingController();
    final employeeId = TextEditingController();
    var role = Role.worker;
    Designation? designation = _isOrgAdmin ? Designation.thoomaiKavalar : null;
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, set) => AlertDialog(
          title: const Text('Add a person'),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              TextField(controller: email, keyboardType: TextInputType.text, decoration: const InputDecoration(labelText: 'Sign-in email or mobile number')),
              const SizedBox(height: 12),
              TextField(controller: name, decoration: const InputDecoration(labelText: 'Full name')),
              const SizedBox(height: 12),
              TextField(controller: employeeId, decoration: const InputDecoration(labelText: 'Employee ID (optional)')),
              const SizedBox(height: 12),
              // Staff type first: it presets the right role (still changeable).
              DropdownButtonFormField<Designation?>(
                value: designation,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Staff type'),
                items: [
                  if (!_isOrgAdmin) const DropdownMenuItem<Designation?>(value: null, child: Text('None / other')),
                  for (final d in Designation.values.where((d) => !_isOrgAdmin || d.role == Role.worker))
                    DropdownMenuItem<Designation?>(value: d, child: Text(d.title, overflow: TextOverflow.ellipsis)),
                ],
                onChanged: (v) => set(() {
                  designation = v;
                  if (v != null && !_isOrgAdmin) role = v.role;
                }),
              ),
              const SizedBox(height: 12),
              if (!_isOrgAdmin)
                DropdownButtonFormField<Role>(
                  value: role,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Role'),
                  items: [for (final r in Role.values) DropdownMenuItem(value: r, child: Text(session.titleOf(r)))],
                  onChanged: (v) => set(() => role = v ?? role),
                )
              else
                const Align(alignment: Alignment.centerLeft, child: Text('Role: Field worker in your organisation')),
            ]),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
            FilledButton(style: FilledButton.styleFrom(minimumSize: const Size(96, 44)), onPressed: () => Navigator.pop(c, true), child: const Text('Next: areas')),
          ],
        ),
      ),
    );
    if (ok != true || !context.mounted) return;
    final typed = email.text.trim();
    final isMobile = !typed.contains('@') && normalizeIndianMobile(typed) != null;
    if (!isMobile && !RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(typed)) {
      showToast('Enter a valid email address or a 10-digit mobile number.', kind: ToastKind.error);
      return;
    }
    final scope = await pickScope(context, dir, title: 'Where will they work?', fixedOrgId: _isOrgAdmin ? _myOrg : null);
    if (scope == null) return;
    await runWrite(
      () => dir.addPreregistration(
        email: email.text,
        role: role,
        areaIds: scope.areaIds,
        name: name.text,
        employeeId: employeeId.text,
        orgId: scope.orgId,
        designation: designation?.key,
      ),
      done: '${emailKey(email.text)} can now sign in.',
    );
  }

  Future<void> _confirmRemove(BuildContext context, Directory dir, Map<String, dynamic> p) async {
    final signedIn = p['claimedBy'] != null;
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text('Remove ${p['name'] ?? p['email']}?'),
        content: Text(signedIn
            ? 'This person has signed in. Removing them deletes all their roles, so they lose access to the app immediately. '
                'Their past attendance, photos and reports are kept. This is recorded in the audit log.'
            : 'They have not signed in yet. They will not be able to sign in unless added again.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger, minimumSize: const Size(96, 44)),
            onPressed: () => Navigator.pop(c, true),
            child: const Text('Remove'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    await runWrite(() => dir.removePerson(p), done: '${p['email']} removed.');
  }

  Widget _importButton(BuildContext context, Directory dir, List<Map<String, dynamic>> people) => OutlinedButton.icon(
        onPressed: () => Navigator.of(context).push(MaterialPageRoute(
          builder: (_) => BulkImportScreen(dir: dir, existingEmails: {for (final p in people) '${p['email']}'}),
        )),
        icon: const Icon(Icons.upload_file_outlined),
        label: const Text('Import many from an Excel sheet'),
      );

  @override
  Widget build(BuildContext context) {
    final dir = Directory(session.user!);
    if (_isOrgAdmin && _myOrg == null) {
      return const MessageView(
        icon: Icons.apartment_outlined,
        title: 'No organisation set for your role',
        body: 'Ask the System administrator to set your organisation.',
      );
    }
    return StreamBuilder<List<Map<String, dynamic>>>(
      stream: dir.preregistrations(orgId: _isOrgAdmin ? _myOrg : null),
      builder: (context, snap) {
        if (snap.hasError) return MessageView(icon: Icons.error_outline, title: 'Could not load people', body: '${snap.error}');
        if (!snap.hasData) return const Center(child: CircularProgressIndicator());
        final people = snap.data!;
        return Scaffold(
          floatingActionButton: FloatingActionButton.extended(
            onPressed: () => _add(context, dir),
            icon: const Icon(Icons.person_add_alt_1_outlined),
            label: const Text('Add a person'),
          ),
          body: people.isEmpty && !_isOrgAdmin
              ? MessageView(
                  icon: Icons.groups_outlined,
                  title: 'Nobody added yet',
                  body: 'Add people by the email they sign in with, one by one or many at once from an Excel sheet. '
                      'They get access the first time they sign in.',
                  actions: [_importButton(context, dir, people)],
                )
              : Column(children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      TextField(
                        controller: _q,
                        onChanged: (_) => setState(() {}),
                        decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Search name, mobile, email or ID', isDense: true),
                      ),
                      if (!_isOrgAdmin) ...[const SizedBox(height: 8), _importButton(context, dir, people)],
                    ]),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: Text(
                        '${people.length} people · ${people.where((p) => p['claimedBy'] != null).length} signed in',
                        style: const TextStyle(color: AppColors.muted, fontSize: 13),
                      ),
                    ),
                  ),
                  Expanded(child: Builder(builder: (context) {
                    final q = _q.text.trim().toLowerCase();
                    final shown = q.isEmpty
                        ? people
                        : people
                            .where((p) => '${p['email']} ${p['name'] ?? ''} ${p['employeeId'] ?? ''}'.toLowerCase().contains(q))
                            .toList();
                    // Built lazily: thousands of people stay smooth.
                    return ListView.builder(
                      padding: const EdgeInsets.fromLTRB(12, 8, 12, 96),
                      itemCount: shown.length,
                      itemBuilder: (context, i) {
                        final p = shown[i];
                        return ListTile(
                          leading: Icon(p['claimedBy'] != null ? Icons.verified_user_outlined : Icons.schedule,
                              color: p['claimedBy'] != null ? AppColors.success : AppColors.turmeric),
                          title: Text(p['name'] == null ? '${p['email']}' : niceName('${p['name']}'), style: const TextStyle(fontWeight: FontWeight.w600)),
                          subtitle: Text(
                            '${p['email']} · ${Designation.fromKey(p['designation'] as String?)?.title ?? session.titleOf(Role.fromKey(p['role'] as String?) ?? Role.worker)} · '
                            '${p['claimedBy'] != null ? 'signed in' : 'not signed in yet'}',
                          ),
                          trailing: (_isOrgAdmin && p['claimedBy'] != null)
                              ? null
                              : IconButton(
                                  tooltip: 'Remove',
                                  icon: const Icon(Icons.delete_outline, color: AppColors.danger),
                                  onPressed: () => _confirmRemove(context, dir, p),
                                ),
                        );
                      },
                    );
                  })),
                ]),
        );
      },
    );
  }
}
