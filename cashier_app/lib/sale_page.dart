import 'package:cashier_app/cart%20panel.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'api.dart' hide InvoiceResult;
import 'cart.dart';
import 'cart_panel.dart';
import 'login_page.dart';

/// The main screen of the cashier: products on one side, the cart on the other.
/// On a wide screen (laptop) both are visible. On a phone the cart opens from the bottom bar.
class SalePage extends StatefulWidget {
  const SalePage({super.key});

  @override
  State<SalePage> createState() => _SalePageState();
}

class _SalePageState extends State<SalePage> {
  final Cart _cart = Cart();
  final _searchCtrl = TextEditingController();
  late Future<List<Product>> _future;
  String _query = '';

  @override
  void initState() {
    super.initState();
    _future = _fetch();
  }

  @override
  void dispose() {
    _cart.dispose();
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<List<Product>> _fetch() async {
    try {
      return await Api.instance.getProducts();
    } on ApiException {
      // the session ended: go back to the login screen
      if (!Api.instance.isLoggedIn) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _goToLogin();
        });
      }
      rethrow;
    }
  }

  void _reload() {
    setState(() {
      _future = _fetch();
    });
  }

  void _goToLogin() {
    Navigator.of(context).pushReplacement(
      MaterialPageRoute(builder: (_) => const LoginPage()),
    );
  }

  void _logout() {
    Api.instance.logout();
    _goToLogin();
  }

  void _afterSale(InvoiceResult result) {
    if (!mounted) return;
    _reload(); // the stock changed
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        icon: const Icon(Icons.check_circle, color: Colors.green, size: 48),
        title: const Text('تمت البيعة'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('فاتورة رقم ${result.invoiceNo}'),
            const SizedBox(height: 8),
            Text(
              formatMoney(result.totalPiasters ?? 0),
              style: Theme.of(ctx).textTheme.headlineSmall,
            ),
            const SizedBox(height: 16),
            const Text('رمز التحقق'),
            const SizedBox(height: 4),
            SelectableText(
              result.verifyCode??'',
              textDirection: TextDirection.ltr,
              style: const TextStyle(
                fontFamily: 'monospace',
                fontWeight: FontWeight.bold,
                fontSize: 18,
              ),
            ),
          ],
        ),
        actions: [
          TextButton.icon(
            icon: const Icon(Icons.copy),
            label: const Text('نسخ الرمز'),
            onPressed: () =>
                Clipboard.setData(ClipboardData(text:result.verifyCode ?? '')),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('تمام'),
          ),
        ],
      ),
    );
  }

  void _openCartSheet() {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
        child: SizedBox(
          height: MediaQuery.of(ctx).size.height * 0.85,
          child: CartPanel(
            cart: _cart,
            onSold: (result) {
              if (ctx.mounted) Navigator.of(ctx).pop();
              _afterSale(result);
            },
          ),
        ),
      ),
    );
  }

  Widget _productsView() {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(8),
          child: TextField(
            controller: _searchCtrl,
            onChanged: (v) => setState(() => _query = v.trim()),
            decoration: const InputDecoration(
              hintText: 'دوّر على منتج...',
              prefixIcon: Icon(Icons.search),
              border: OutlineInputBorder(),
              isDense: true,
            ),
          ),
        ),
        Expanded(
          child: FutureBuilder<List<Product>>(
            future: _future,
            builder: (context, snapshot) {
              if (snapshot.connectionState != ConnectionState.done) {
                return const Center(child: CircularProgressIndicator());
              }

              if (snapshot.hasError) {
                return Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text('${snapshot.error}', textAlign: TextAlign.center),
                        const SizedBox(height: 16),
                        FilledButton(
                          onPressed: _reload,
                          child: const Text('حاول تاني'),
                        ),
                      ],
                    ),
                  ),
                );
              }

              final q = _query.toLowerCase();
              final products = snapshot.data!
                  .where((p) => p.name.toLowerCase().contains(q))
                  .toList();
              if (products.isEmpty) {
                return const Center(child: Text('مفيش منتجات مطابقة'));
              }

              return ListenableBuilder(
                listenable: _cart,
                builder: (context, _) => ListView.separated(
                  itemCount: products.length,
                  separatorBuilder: (_, __) => const Divider(height: 1),
                  itemBuilder: (context, i) {
                    final p = products[i];
                    final outOfStock = p.stockQty <= 0;
                    final inCart = _cart.qtyOf(p.id);
                    return ListTile(
                      enabled: !outOfStock,
                      onTap: () {
                        if (!_cart.add(p)) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text('وصلت لأقصى كمية في المخزون'),
                            ),
                          );
                        }
                      },
                      title: Text(p.name),
                      subtitle: Text(
                        outOfStock ? 'خلص من المخزون' : 'المخزون: ${p.stockQty}',
                      ),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (inCart > 0)
                            Padding(
                              padding: const EdgeInsetsDirectional.only(end: 8),
                              child: Chip(
                                label: Text('×$inCart'),
                                visualDensity: VisualDensity.compact,
                              ),
                            ),
                          Text(
                            formatMoney(p.pricePiasters),
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                        ],
                      ),
                    );
                  },
                ),
              );
            },
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final user = Api.instance.user;
    final wide = MediaQuery.of(context).size.width >= 800;

    return Scaffold(
      appBar: AppBar(
        title: const Text('البيع'),
        actions: [
          if (user != null)
            Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8),
                child: Text('${user.name} (${user.roleLabel})'),
              ),
            ),
          IconButton(
            tooltip: 'تحديث',
            icon: const Icon(Icons.refresh),
            onPressed: _reload,
          ),
          IconButton(
            tooltip: 'خروج',
            icon: const Icon(Icons.logout),
            onPressed: _logout,
          ),
        ],
      ),
      body: wide
          ? Row(
              children: [
                Expanded(child: _productsView()),
                const VerticalDivider(width: 1),
                SizedBox(
                  width: 400,
                  child: CartPanel(cart: _cart, onSold: _afterSale),
                ),
              ],
            )
          : _productsView(),
      bottomNavigationBar: wide
          ? null
          : ListenableBuilder(
              listenable: _cart,
              builder: (context, _) => SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(8),
                  child: FilledButton.icon(
                    onPressed: _cart.isEmpty ? null : _openCartSheet,
                    style: FilledButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    icon: const Icon(Icons.shopping_cart_outlined),
                    label: Text(
                      'السلة (${_cart.itemCount}) - ${formatMoney(_cart.subtotalPiasters)}',
                    ),
                  ),
                ),
              ),
            ),
    );
  }
}