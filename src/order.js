const PHONE_PATTERN = /^[+\d().\s-]{7,24}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PAYMENT_METHODS = new Set(['Zelle', 'Chime', 'Apple Pay', 'Cash App']);

function configuredPhoneNumber(value) {
  const digits = String(value || '').replace(/\D/g, '');
  const isFictionalNanpNumber = digits.length === 11
    && digits.startsWith('1')
    && digits.slice(4, 7) === '555'
    && /^01\d{2}$/.test(digits.slice(7));
  return digits.length >= 8 && digits.length <= 15 && digits[0] !== '0' && !isFictionalNanpNumber ? digits : null;
}

function configuredWhatsAppNumber(value = process.env.WHATSAPP_NUMBER) {
  return configuredPhoneNumber(value);
}

function configuredSmsNumber(value = process.env.SMS_NUMBER) {
  return configuredPhoneNumber(value);
}

function resolveProductPrice(product) {
  return product.priceConfirmed === true
    ? (Number.isFinite(product.salePrice) ? product.salePrice : Number.isFinite(product.price) ? product.price : null)
    : null;
}

const ALLOWED_WEIGHTS = [12, 13, 14, 15, 16];

function normalizeWeight(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  const match = raw.match(/(\d{1,2})/);
  if (!match) return '';
  const numeric = Number(match[1]);
  return ALLOWED_WEIGHTS.includes(numeric) ? String(numeric) : '';
}

function productRequiresWeight(product) {
  const category = String(product?.category || '').trim().toLowerCase();
  const ballCategories = new Set(['bowling-ball', 'performance-bowling-balls', 'beginner-bowling-balls', 'spare-bowling-balls']);
  if (ballCategories.has(category)) return true;
  const weights = Array.isArray(product?.weights) ? product.weights.filter(entry => entry && (entry.value != null || entry.label)) : [];
  return weights.length > 0;
}

function validateOrderItem(rawItem, products, indexLabel) {
  const productId = String(rawItem.productId || rawItem.id || '').trim();
  const quantity = Number(rawItem.quantity);
  const rawWeight = String(rawItem.weight ?? rawItem.selectedWeight ?? rawItem.weightValue ?? '').trim();
  const weight = normalizeWeight(rawWeight);

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    return { error: `${indexLabel}: choose a quantity from 1 to 50.` };
  }

  const product = products.find(item => String(item._id || item.slug) === productId || item.slug === productId);
  if (!product) return { error: `${indexLabel}: that product is no longer available. Refresh the catalogue and try again.` };

  if (productRequiresWeight(product)) {
    if (!rawWeight) return { error: `Select a weight for ${product.brand} ${product.name} before placing your order.` };
    if (!weight) return { error: `Weight for ${product.brand} ${product.name} must be between 12 lbs and 16 lbs.` };
  }

  return {
    item: {
      productId: String(product._id || product.slug),
      slug: product.slug,
      name: product.name,
      brand: product.brand,
      sku: String(product.sku || ''),
      price: resolveProductPrice(product),
      quantity,
      weight
    },
    product
  };
}

function validateOrder(body, products) {
  const customerName = String(body.customerName || '').trim();
  const customerPhone = String(body.customerPhone || '').trim();
  const email = String(body.email || '').trim();
  const shippingAddress = String(body.shippingAddress || '').trim();
  const paymentMethod = String(body.paymentMethod || '').trim();
  const requirements = String(body.requirements || '').trim();

  if (customerName.length < 2 || customerName.length > 100) return { error: 'Enter your name (2 to 100 characters).' };
  if (!PHONE_PATTERN.test(customerPhone) || customerPhone.replace(/\D/g, '').length < 7) return { error: 'Enter a valid phone number.' };
  if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) return { error: 'Enter a valid email address, or leave it blank.' };
  if (shippingAddress.length < 10 || shippingAddress.length > 300) return { error: 'Enter your shipping address (10 to 300 characters).' };
  if (!PAYMENT_METHODS.has(paymentMethod)) return { error: 'Choose a supported payment method.' };
  if (requirements.length > 500) return { error: 'Additional requirements must be 500 characters or fewer.' };

  const rawItems = Array.isArray(body.items) && body.items.length
    ? body.items
    : (String(body.productId || '').trim() ? [{ productId: body.productId, quantity: body.quantity, weight: body.weight ?? body.selectedWeight }] : []);

  if (!rawItems.length) return { error: 'Select at least one product before placing your order.' };
  if (rawItems.length > 20) return { error: 'You can order up to 20 different items at once.' };

  const items = [];
  const seen = new Set();
  for (let index = 0; index < rawItems.length; index += 1) {
    const validated = validateOrderItem(rawItems[index], products, `Item ${index + 1}`);
    if (validated.error) return { error: validated.error };
    const dedupeKey = `${validated.item.productId}::${validated.item.weight}`;
    if (seen.has(dedupeKey)) return { error: `${validated.item.brand} ${validated.item.name} with the same weight was selected more than once. Combine quantities before ordering.` };
    seen.add(dedupeKey);
    items.push(validated.item);
  }

  const primary = items[0];
  return {
    order: {
      customerName,
      customerPhone,
      email,
      shippingAddress,
      quantity: primary.quantity,
      paymentMethod,
      requirements,
      product: primary,
      items
    }
  };
}

function formatOrderItemLine(item) {
  const price = Number.isFinite(item.price) ? `$${item.price.toFixed(2)} USD` : 'Contact for price';
  const weight = item.weight ? ` | Weight: ${item.weight}${/lb/i.test(item.weight) ? '' : ' lb'}` : '';
  return `- ${item.brand} ${item.name}${weight} | Qty: ${item.quantity} | ${price}`;
}

function buildWhatsAppMessage(order) {
  const items = Array.isArray(order.items) && order.items.length ? order.items : [order.product];
  const lines = [
    'BowlersMechanic order enquiry',
    '',
    `Customer: ${order.customerName}`,
    `Phone: ${order.customerPhone}`,
    ...(order.email ? [`Email: ${order.email}`] : []),
    ...(order.shippingAddress ? [`Shipping address: ${order.shippingAddress}`] : []),
    '',
    'Items:',
    ...items.map(formatOrderItemLine),
    '',
    ...(order.paymentMethod ? [`Preferred payment method: ${order.paymentMethod}`] : []),
    ...(order.requirements ? [`Additional requirements: ${order.requirements}`] : []),
    '',
    'Unconfirmed prices and shipping costs must be confirmed by the owner before the order is finalised.'
  ];
  return lines.join('\n');
}

module.exports = { buildWhatsAppMessage, configuredPhoneNumber, configuredSmsNumber, configuredWhatsAppNumber, validateOrder };