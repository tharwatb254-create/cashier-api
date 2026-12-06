import 'package:flutter/foundation.dart';
import 'api.dart';

class CartLine {
  final Product product;
  int qty;

  CartLine(this.product, this.qty);

  int get totalPiasters => product.pricePiasters * qty;
}

/// The shopping cart of the current sale.
/// It is a ChangeNotifier: any screen listening to it is redrawn when it changes.
class Cart extends ChangeNotifier {
  final Map<int, CartLine> _lines = {}; // product id -> line

  List<CartLine> get lines => _lines.values.toList();
  bool get isEmpty => _lines.isEmpty;
  int get itemCount => _lines.values.fold(0, (sum, l) => sum + l.qty);
  int get subtotalPiasters =>
      _lines.values.fold(0, (sum, l) => sum + l.totalPiasters);

  int qtyOf(int productId) => _lines[productId]?.qty ?? 0;

  /// product id -> quantity, the shape the API wants
  Map<int, int> get quantities => {
    for (final l in _lines.values) l.product.id: l.qty,
  };

  /// Returns false when the stock does not allow one more piece.
  bool add(Product p) {
    final line = _lines[p.id];
    if (line == null) {
      if (p.stockQty < 1) return false;
      _lines[p.id] = CartLine(p, 1);
    } else {
      if (line.qty >= p.stockQty) return false;
      line.qty++;
    }
    notifyListeners();
    return true;
  }

  void decrease(int productId) {
    final line = _lines[productId];
    if (line == null) return;
    if (line.qty <= 1) {
      _lines.remove(productId);
    } else {
      line.qty--;
    }
    notifyListeners();
  }

  void clear() {
    _lines.clear();
    notifyListeners();
  }
}
