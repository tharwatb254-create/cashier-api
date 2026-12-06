import 'dart:convert';
import 'package:http/http.dart' as http;
import 'config.dart';

/// An error with a message that is safe to show to the cashier.
class ApiException implements Exception {
  final String message;
  ApiException(this.message);

  @override
  String toString() => message;
}

class AppUser {
  final int id;
  final String name;
  final String role; // 'admin' or 'cashier'

  AppUser({required this.id, required this.name, required this.role});

  factory AppUser.fromJson(Map<String, dynamic> j) =>
      AppUser(id: j['id'], name: j['name'], role: j['role']);

  String get roleLabel => role == 'admin' ? 'أدمن' : 'كاشير';
}

class Product {
  final int id;
  final String name;
  final int pricePiasters; // money is always whole piasters (5 EGP = 500)
  final int stockQty;

  Product({
    required this.id,
    required this.name,
    required this.pricePiasters,
    required this.stockQty,
  });

  factory Product.fromJson(Map<String, dynamic> j) => Product(
    id: j['id'],
    name: j['name'],
    pricePiasters: j['price_piasters'],
    stockQty: j['stock_qty'],
  );
}

class InvoiceResult {
  final int invoiceNo;
  final int totalPiasters;
  final int discountPiasters;
  final String paymentMethod;
  final String verifyCode; // the random code inside the invoice QR

  InvoiceResult({
    required this.invoiceNo,
    required this.totalPiasters,
    required this.discountPiasters,
    required this.paymentMethod,
    required this.verifyCode,
  });

  factory InvoiceResult.fromJson(Map<String, dynamic> j) => InvoiceResult(
    invoiceNo: j['invoice_no'],
    totalPiasters: j['total_piasters'],
    discountPiasters: j['discount_piasters'],
    paymentMethod: j['payment_method'],
    verifyCode: j['verify_code'],
  );
}

/// 500 -> "5 ج.م", 1250 -> "12.50 ج.م"
String formatMoney(int piasters) {
  final pounds = piasters / 100;
  return pounds == pounds.roundToDouble()
      ? '${pounds.round()} ج.م'
      : '${pounds.toStringAsFixed(2)} ج.م';
}

/// The one place that talks to the API.
class Api {
  Api._();
  static final Api instance = Api._();

  String? _token; // kept in memory only for now: closing the app logs out
  AppUser? user;

  bool get isLoggedIn => _token != null;

  Map<String, String> get _headers => {
    'Content-Type': 'application/json',
    if (_token != null) 'Authorization': 'Bearer $_token',
  };

  Future<dynamic> _send(Future<http.Response> Function() call) async {
    final http.Response res;
    try {
      res = await call().timeout(const Duration(seconds: 15));
    } catch (_) {
      throw ApiException('مش قادر أوصل للسيرفر. اتأكد إن الـ API شغّال');
    }

    dynamic body;
    try {
      body = res.body.isEmpty ? null : jsonDecode(utf8.decode(res.bodyBytes));
    } catch (_) {
      throw ApiException('رد غير مفهوم من السيرفر (${res.statusCode})');
    }

    if (res.statusCode >= 200 && res.statusCode < 300) return body;

    if (res.statusCode == 401 && _token != null) {
      logout();
      throw ApiException('انتهت الجلسة، سجّل دخول من جديد');
    }
    final msg = (body is Map && body['error'] != null)
        ? body['error'].toString()
        : 'حصل خطأ (${res.statusCode})';
    throw ApiException(msg);
  }

  Future<void> login(String username, String password) async {
    try {
      final body = await _send(
        () => http.post(
          Uri.parse('$apiBaseUrl/auth/login'),
          headers: _headers,
          body: jsonEncode({'username': username, 'password': password}),
        ),
      );
      _token = body['token'] as String;
      user = AppUser.fromJson(body['user'] as Map<String, dynamic>);
    } on ApiException catch (e) {
      if (e.message == 'Wrong username or password') {
        throw ApiException('اسم المستخدم أو كلمة السر غلط');
      }
      rethrow;
    }
  }

  void logout() {
    _token = null;
    user = null;
  }

  Future<List<Product>> getProducts() async {
    final body = await _send(
      () => http.get(Uri.parse('$apiBaseUrl/products'), headers: _headers),
    );
    return (body as List)
        .map((e) => Product.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// Sends the sale. The app only sends product ids and quantities:
  /// the server calculates prices and totals itself.
  Future<InvoiceResult> createInvoice({
    required Map<int, int> quantities, // product id -> quantity
    required int discountPiasters,
    required String paymentMethod, // cash / card / wallet
    String customerPhone = '',
  }) async {
    final body = await _send(
      () => http.post(
        Uri.parse('$apiBaseUrl/invoices'),
        headers: _headers,
        body: jsonEncode({
          'items': [
            for (final e in quantities.entries)
              {'product_id': e.key, 'qty': e.value},
          ],
          'discount_piasters': discountPiasters,
          'payment_method': paymentMethod,
          if (customerPhone.isNotEmpty) 'customer_phone': customerPhone,
        }),
      ),
    );
    return InvoiceResult.fromJson(body as Map<String, dynamic>);
  }
}
