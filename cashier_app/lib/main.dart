import 'package:flutter/material.dart';
import 'login_page.dart';

void main() => runApp(const CashierApp());

class CashierApp extends StatelessWidget {
  const CashierApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'الكاشير',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorSchemeSeed: const Color(0xFF4B6A53),
      ),
      // The whole app is Arabic, so everything goes right-to-left
      builder: (context, child) =>
          Directionality(textDirection: TextDirection.rtl, child: child!),
      home: const LoginPage(),
    );
  }
}
