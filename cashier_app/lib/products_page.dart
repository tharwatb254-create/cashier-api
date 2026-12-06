import 'package:flutter/material.dart';
import 'api.dart';
import 'login_page.dart';

class ProductsPage extends StatefulWidget {
  const ProductsPage({super.key});

  @override
  State<ProductsPage> createState() => _ProductsPageState();
}

class _ProductsPageState extends State<ProductsPage> {
  late Future<List<Product>> _future;

  @override
  void initState() {
    super.initState();
    _future = _fetch();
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
    Navigator.of(
      context,
    ).pushReplacement(MaterialPageRoute(builder: (_) => const LoginPage()));
  }

  void _logout() {
    Api.instance.logout();
    _goToLogin();
  }

  @override
  Widget build(BuildContext context) {
    final user = Api.instance.user;

    return Scaffold(
      appBar: AppBar(
        title: const Text('المنتجات'),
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
      body: FutureBuilder<List<Product>>(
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

          final products = snapshot.data!;
          if (products.isEmpty) {
            return const Center(child: Text('مفيش منتجات لسه'));
          }

          return RefreshIndicator(
            onRefresh: () async => _reload(),
            child: ListView.separated(
              physics: const AlwaysScrollableScrollPhysics(),
              itemCount: products.length,
              separatorBuilder: (_, __) => const Divider(height: 1),
              itemBuilder: (context, i) {
                final p = products[i];
                final outOfStock = p.stockQty <= 0;
                return ListTile(
                  title: Text(p.name),
                  subtitle: Text(
                    outOfStock ? 'خلص من المخزون' : 'المخزون: ${p.stockQty}',
                    style: outOfStock
                        ? TextStyle(color: Theme.of(context).colorScheme.error)
                        : null,
                  ),
                  trailing: Text(
                    formatMoney(p.pricePiasters),
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                );
              },
            ),
          );
        },
      ),
    );
  }
}
