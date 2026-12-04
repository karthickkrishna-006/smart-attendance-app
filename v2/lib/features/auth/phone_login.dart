import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart' show FirebaseAuthException;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../app/strings.dart';
import '../../app/theme.dart';
import '../../app/ui.dart';
import '../../data/auth_service.dart';
import '../../domain/phone.dart';

/// Sign in with a mobile number and an SMS code: the easiest way in for field
/// staff. Type the number, tap one button, type the 6 digits (they are
/// checked as soon as the sixth is typed). Access still comes only from the
/// role the administrator prepared for that number.
class PhoneLoginCard extends StatefulWidget {
  const PhoneLoginCard({super.key});
  @override
  State<PhoneLoginCard> createState() => _PhoneLoginCardState();
}

class _PhoneLoginCardState extends State<PhoneLoginCard> {
  final _number = TextEditingController();
  final _code = TextEditingController();
  PhoneChallenge? _challenge;
  String? _e164;
  bool _busy = false;
  int _left = 0;
  Timer? _timer;

  @override
  void dispose() {
    _timer?.cancel();
    _number.dispose();
    _code.dispose();
    super.dispose();
  }

  String _message(Object e, Strings s) {
    if (e is FirebaseAuthException) {
      switch (e.code) {
        case 'invalid-verification-code':
          return s.t('otpWrong');
        case 'session-expired':
        case 'code-expired':
          return s.t('otpExpired');
        case 'invalid-phone-number':
          return s.t('phoneInvalid');
        case 'too-many-requests':
          return s.t('otpTooMany');
        case 'quota-exceeded':
          return s.t('otpQuota');
        case 'network-request-failed':
          return s.t('otpNoNet');
        case 'app-not-authorized':
        case 'missing-client-identifier':
        case 'invalid-app-credential':
          return s.t('otpSetup');
      }
    }
    return AuthService.describe(e);
  }

  void _startTimer() {
    _timer?.cancel();
    final sentAt = DateTime.now();
    setState(() => _left = resendSeconds);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      final left = resendRemaining(sentAt, DateTime.now());
      setState(() => _left = left);
      if (left == 0) t.cancel();
    });
  }

  Future<void> _send({bool again = false}) async {
    final s = Strings.of(context);
    final e164 = again ? _e164 : normalizeIndianMobile(_number.text);
    if (e164 == null) {
      showToast(s.t('phoneInvalid'), kind: ToastKind.error);
      return;
    }
    setState(() => _busy = true);
    try {
      final c = await AuthService.sendPhoneCode(e164, resendToken: again ? _challenge?.resendToken : null);
      if (!mounted) return;
      // null: the phone confirmed the number itself and the person is signed in.
      if (c != null) {
        setState(() {
          _challenge = c;
          _e164 = e164;
          _code.clear();
        });
        _startTimer();
      }
    } catch (e) {
      if (mounted) showToast(_message(e, s), kind: ToastKind.error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _verify() async {
    final s = Strings.of(context);
    final c = _challenge;
    if (c == null || _busy || !isOtpComplete(_code.text)) return;
    setState(() => _busy = true);
    try {
      await AuthService.confirmPhoneCode(c, _code.text);
    } catch (e) {
      if (mounted) {
        _code.clear();
        showToast(_message(e, s), kind: ToastKind.error);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _changeNumber() {
    _timer?.cancel();
    setState(() {
      _challenge = null;
      _e164 = null;
      _code.clear();
      _left = 0;
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    final waiting = _challenge != null;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(s.t('phoneTitle'), textAlign: TextAlign.center, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: AppColors.ink)),
      const SizedBox(height: 14),
      if (!waiting) ...[
        TextField(
          controller: _number,
          enabled: !_busy,
          keyboardType: TextInputType.phone,
          autofillHints: const [AutofillHints.telephoneNumberNational],
          inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9 +\-]')), LengthLimitingTextInputFormatter(16)],
          style: const TextStyle(fontSize: 24, letterSpacing: 1.5, fontWeight: FontWeight.w600),
          decoration: InputDecoration(labelText: s.t('phoneLabel'), hintText: s.t('phoneHint'), prefixText: '+91  '),
          onSubmitted: (_) => _send(),
        ),
        const SizedBox(height: 14),
        SizedBox(
          height: 56,
          child: FilledButton.icon(
            onPressed: _busy ? null : _send,
            icon: _busy
                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white))
                : const Icon(Icons.sms_outlined),
            label: Text(_busy ? s.t('sendingCode') : s.t('sendCode'), style: const TextStyle(fontSize: 18)),
          ),
        ),
      ] else ...[
        Text(s.t('codeSentTo', {'phone': formatMobile(_e164 ?? '')}), textAlign: TextAlign.center, style: const TextStyle(fontSize: 16)),
        const SizedBox(height: 4),
        Text(s.t('enterCode'), textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 12),
        TextField(
          controller: _code,
          enabled: !_busy,
          autofocus: true,
          textAlign: TextAlign.center,
          keyboardType: TextInputType.number,
          autofillHints: const [AutofillHints.oneTimeCode],
          inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
          style: const TextStyle(fontSize: 32, letterSpacing: 10, fontWeight: FontWeight.w700),
          decoration: const InputDecoration(counterText: ''),
          onChanged: (v) {
            if (isOtpComplete(v)) _verify();
          },
        ),
        const SizedBox(height: 12),
        if (_busy)
          Center(
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.5)),
              const SizedBox(width: 10),
              Text(s.t('verifying')),
            ]),
          )
        else
          OutlinedButton(
            onPressed: _left > 0 ? null : () => _send(again: true),
            child: Text(_left > 0 ? s.t('resendIn', {'s': '$_left'}) : s.t('resendNow')),
          ),
        TextButton(onPressed: _busy ? null : _changeNumber, child: Text(s.t('changeNumber'))),
      ],
    ]);
  }
}
