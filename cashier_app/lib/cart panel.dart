import 'package:flutter/material.dart';
import 'api.dart';
import 'cart.dart';

/// The cart: lines, discount, payment method, customer phone, total and the checkout button.
class CartPanel extends StatefulWidget {
  final Cart cart;
  final void Function(InvoiceResult result) onSold;

  const CartPanel({super.key, required this.cart, required this.onSold});

  @override
  State<CartPanel> createState() => _CartPanelState();
}

class InvoiceResult {
  String? get verifyCode => null;

  int? get totalPiasters => null;

  get invoiceNo => null;
}

class _CartPanelState extends State<CartPanel> {
  final _discountCtrl = TextEditingController();
  final _phoneCtrl = TextEditingController();
  String _method = 'cash'; // cash / card / wallet
  bool _loading = false;
  String? _error;

  @override
  void dispose() {
    _discountCtrl.dispose();
    _phoneCtrl.dispose();
    super.dispose();
  }

  /// The discount in piasters. Empty = 0. null = the text is not a valid number.
  int? get _discountPiasters {
    final text = _discountCtrl.text.trim().replaceAll(',', '.');
    if (text.isEmpty) return 0;
    final value = double.tryParse(text);
    if (value == null || value < 0) return null;
    return (value * 100).round();
  }

  Future<void> _checkout() async {
    final discount = _discountPiasters;
    if (discount == null) {
      setState(() => _error = 'الخصم لازم يكون رقم');
      return;
    }
    if (discount > widget.cart.subtotalPiasters) {
      setState(() => _error = 'الخصم أكبر من إجمالي الفاتورة');
      return;
    }

    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final result = await Api.instance.createInvoice(
        quantities: widget.cart.quantities,
        discountPiasters: discount,
        paymentMethod: _method,
        customerPhone: _phoneCtrl.text.trim(),
      );
      widget.cart.clear();
      if (mounted) {
        _discountCtrl.clear();
        _phoneCtrl.clear();
        setState(() => _loading = false);
      }
      widget.onSold(result as InvoiceResult);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    }
  }

  Widget _lineTile(CartLine line) {
    return ListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(line.product.name),
      subtitle: Text(
        '${formatMoney(line.product.pricePiasters)} × ${line.qty} = ${formatMoney(line.totalPiasters)}',
      ),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton(
            icon: const Icon(Icons.remove_circle_outline),
            onPressed: _loading
                ? null
                : () => widget.cart.decrease(line.product.id),
          ),
          Text('${line.qty}', style: Theme.of(context).textTheme.titleMedium),
          IconButton(
            icon: const Icon(Icons.add_circle_outline),
            onPressed: _loading
                ? null
                : () {
                    if (!widget.cart.add(line.product)) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text('وصلت لأقصى كمية في المخزون'),
                        ),
                      );
                    }
                  },
          ),
        ],
      ),
    );
  }

  Widget _row(String label, String value, {bool bold = false}) {
    final style = bold ? Theme.of(context).textTheme.titleMedium : null;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label, style: style),
          Text(value, style: style),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;

    return ListenableBuilder(
      listenable: widget.cart,
      builder: (context, _) {
        final cart = widget.cart;
        final discount = _discountPiasters;
        final validDiscount =
            (discount != null && discount <= cart.subtotalPiasters)
            ? discount
            : 0;
        final total = cart.subtotalPiasters - validDiscount;

        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 8),
              child: Row(
                children: [
                  Text('السلة', style: Theme.of(context).textTheme.titleLarge),
                  const Spacer(),
                  if (!cart.isEmpty)
                    TextButton(
                      onPressed: _loading ? null : cart.clear,
                      child: const Text('تفريغ'),
                    ),
                ],
              ),
            ),
            const Divider(height: 1),
            Expanded(
              child: cart.isEmpty
                  ? const Center(
                      child: Padding(
                        padding: EdgeInsets.all(24),
                        child: Text(
                          'السلة فاضية. اضغط على منتج عشان تضيفه',
                          textAlign: TextAlign.center,
                        ),
                      ),
                    )
                  : ListView(
                      padding: const EdgeInsets.all(12),
                      children: [
                        for (final line in cart.lines) _lineTile(line),
                        const Divider(),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _discountCtrl,
                          enabled: !_loading,
                          keyboardType: const TextInputType.numberWithOptions(
                            decimal: true,
                          ),
                          onChanged: (_) => setState(() => _error = null),
                          decoration: const InputDecoration(
                            labelText: 'خصم (بالجنيه) - اختياري',
                            prefixIcon: Icon(Icons.percent),
                            border: OutlineInputBorder(),
                            isDense: true,
                          ),
                        ),
                        const SizedBox(height: 12),
                        TextField(
                          controller: _phoneCtrl,
                          enabled: !_loading,
                          keyboardType: TextInputType.phone,
                          decoration: const InputDecoration(
                            labelText: 'رقم العميل (واتساب) - اختياري',
                            prefixIcon: Icon(Icons.phone_outlined),
                            border: OutlineInputBorder(),
                            isDense: true,
                          ),
                        ),
                        const SizedBox(height: 12),
                        SegmentedButton<String>(
                          segments: const [
                            ButtonSegment(value: 'cash', label: Text('كاش')),
                            ButtonSegment(value: 'card', label: Text('كارت')),
                            ButtonSegment(
                              value: 'wallet',
                              label: Text('محفظة'),
                            ),
                          ],
                          selected: {_method},
                          onSelectionChanged: _loading
                              ? null
                              : (s) => setState(() => _method = s.first),
                        ),
                      ],
                    ),
            ),
            const Divider(height: 1),
            Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _row(
                    'الإجمالي قبل الخصم',
                    formatMoney(cart.subtotalPiasters),
                  ),
                  if (validDiscount > 0)
                    _row('الخصم', '- ${formatMoney(validDiscount)}'),
                  _row('المطلوب', formatMoney(total), bold: true),
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(
                        _error!,
                        textAlign: TextAlign.center,
                        style: TextStyle(color: colors.error),
                      ),
                    ),
                  const SizedBox(height: 10),
                  FilledButton.icon(
                    onPressed: (cart.isEmpty || _loading) ? null : _checkout,
                    style: FilledButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    icon: _loading
                        ? const SizedBox(
                            height: 16,
                            width: 16,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.check),
                    label: const Text('إتمام البيع'),
                  ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}
