import 'package:flutter/foundation.dart' show kIsWeb;

/// Only for testing on a REAL phone: write the laptop's address on the Wi-Fi here,
/// for example 'http://192.168.1.20:3000'. Leave it empty for Chrome or the emulator.
const String realPhoneUrl = '';

/// Where the API lives.
/// - Chrome: the API runs on the same laptop, so "localhost" works.
/// - Android emulator: 10.0.2.2 means "the laptop".
String get apiBaseUrl {
  if (kIsWeb) return 'http://localhost:3000';
  if (realPhoneUrl.isNotEmpty) return realPhoneUrl;
  return 'http://10.0.2.2:3000';
}
