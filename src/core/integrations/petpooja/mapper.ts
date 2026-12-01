export interface PetpoojaAddonItem {
  id: string;
  name: string;
  group_name: string;
  price: string;
}

export interface PetpoojaOrderItem {
  id: string;
  name: string;
  price: string;
  qty: string;
  tax_inclusive: "1" | "0";
  addonitem: PetpoojaAddonItem[];
}

export interface PetpoojaTax {
  id: string;
  title: string;
  type: string;
  price: string;
  tax: string;
}

export interface PetpoojaDiscount {
  id: string;
  title: string;
  type: string;
  price: string;
}

export interface PetpoojaSaveOrderPayload {
  app_key: string;
  app_secret: string;
  access_token: string;
  res_name: string;
  address: string;
  Contact_information: string;
  restID: string;
  OrderInfo: {
    Customer: {
      name: string;
      email: string;
      address: string;
      phone: string;
    };
    Order: {
      orderID: string;
      preorder_date: string;
      minimum_prep_time: string;
      collect_cash: "1" | "0";
      otp?: string;
      details?: string;
      ondc_bap?: string;
      urgent_order?: "0" | "1";
      urgent_time?: string;
    };
    OrderItem: PetpoojaOrderItem[];
    Tax: PetpoojaTax[];
    Discount: PetpoojaDiscount[];
  };
}

export interface PetpoojaCredentials {
  appKey?: string;
  appSecret?: string;
  accessToken?: string;
}

export class PetpoojaValidationError extends Error {
  readonly missingFields: string[];

  constructor(missingFields: string[]) {
    super(`Missing required Petpooja order fields: ${missingFields.join(", ")}`);
    this.name = "PetpoojaValidationError";
    this.missingFields = missingFields;
    Object.setPrototypeOf(this, PetpoojaValidationError.prototype);
  }
}

/**
 * Addons are real POS line items: Petpooja prints the addon name and charges
 * its price. A missing id, name or price is therefore a validation failure —
 * never something to paper over with a generated id, the literal Addon or 0,
 * which would put an item on the kitchen ticket that nobody ordered and bill
 * the customer for it.
 */
function collectAddons(
  rawModifiers: unknown,
  itemIndex: number,
  missingFields: string[],
): PetpoojaAddonItem[] {
  if (rawModifiers === undefined || rawModifiers === null) return [];
  if (!Array.isArray(rawModifiers)) {
    missingFields.push('order.items[' + itemIndex + '].addons');
    return [];
  }
  return rawModifiers.map((mod: any, addonIndex: number) => {
    const path = 'order.items[' + itemIndex + '].addons[' + addonIndex + ']';

    const addonId = mod?.id ?? mod?.addonId;
    const hasId =
      (typeof addonId === 'string' && addonId.trim() !== '') ||
      typeof addonId === 'number';
    if (!hasId) missingFields.push(path + '.id');

    const addonName = mod?.name;
    if (typeof addonName !== 'string' || addonName.trim() === '') {
      missingFields.push(path + '.name');
    }

    const rawPrice = mod?.price ?? mod?.unitPrice;
    const addonPrice = Number(rawPrice);
    const priceMissing =
      rawPrice === undefined ||
      rawPrice === null ||
      (typeof rawPrice === 'string' && rawPrice.trim() === '') ||
      !Number.isFinite(addonPrice) ||
      addonPrice < 0;
    if (priceMissing) missingFields.push(path + '.price');

    return {
      id: hasId ? String(addonId).trim() : '',
      name: typeof addonName === 'string' ? addonName : '',
      group_name: String(mod?.groupName || mod?.group_name || 'Addons'),
      price: priceMissing ? '' : String(rawPrice),
    };
  });
}

export function mapOrderToPetpoojaSaveOrder(
  order: any,
  store?: any,
  creds?: PetpoojaCredentials,
): PetpoojaSaveOrderPayload {
  if (!order || typeof order !== "object") {
    throw new PetpoojaValidationError(["order"]);
  }

  const missingFields: string[] = [];
  const addonsByItemIndex = new Map<number, PetpoojaAddonItem[]>();

  // 1. Order ID
  const orderId = order.id || order.orderId || order.orderID;
  if (!orderId || (typeof orderId === "string" && !orderId.trim())) {
    missingFields.push("order.id");
  }

  // 2. Store info: name, address, phone
  const storeName = store?.name;
  if (!storeName || (typeof storeName === "string" && !storeName.trim())) {
    missingFields.push("store.name");
  }

  const storeAddress = store?.address;
  if (!storeAddress || (typeof storeAddress === "string" && !storeAddress.trim())) {
    missingFields.push("store.address");
  }

  const storePhone = store?.phone;
  if (!storePhone || (typeof storePhone === "string" && !storePhone.trim())) {
    missingFields.push("store.phone");
  }

  if (!store?.petpoojaRestId) {
    missingFields.push("store.petpoojaRestId");
  }

  // 3. Customer: name and phone
  const customerName = order.deliveryAddress?.contactName || order.customerName || order.customer?.name;
  if (!customerName || (typeof customerName === "string" && !customerName.trim())) {
    missingFields.push("order.customer.name");
  }

  const customerPhone = order.deliveryAddress?.contactPhone || order.customerPhone || order.customer?.phone;
  if (!customerPhone || (typeof customerPhone === "string" && !customerPhone.trim())) {
    missingFields.push("order.customer.phone");
  }

  // 4. Order items: at least one item with a real id, name, positive price, positive integer quantity
  const items = order.items;
  if (!Array.isArray(items) || items.length === 0) {
    missingFields.push("order.items");
  } else {
    items.forEach((item: any, index: number) => {
      if (!item?.productId && !item?.id) {
        missingFields.push(`order.items[${index}].id`);
      }

      const itemName = item?.productName || item?.name;
      if (!itemName || (typeof itemName === "string" && !itemName.trim())) {
        missingFields.push(`order.items[${index}].name`);
      }

      const itemPrice = Number(item?.price ?? item?.unitPrice);
      if (
        (item?.price === undefined || item?.price === null) &&
        (item?.unitPrice === undefined || item?.unitPrice === null)
      ) {
        missingFields.push(`order.items[${index}].price`);
      } else if (isNaN(itemPrice) || itemPrice <= 0) {
        missingFields.push(`order.items[${index}].price`);
      }

      const itemQty = Number(item?.quantity ?? item?.qty);
      if (
        (item?.quantity === undefined && item?.qty === undefined) ||
        item?.quantity === null ||
        item?.qty === null ||
        isNaN(itemQty) ||
        !Number.isInteger(itemQty) ||
        itemQty <= 0
      ) {
        missingFields.push(`order.items[${index}].quantity`);
      }

      addonsByItemIndex.set(
        index,
        collectAddons(
          item?.selectedModifiers ?? item?.modifiers,
          index,
          missingFields,
        ),
      );
    });
  }

  // 6. A delivery KOT without a drop address is not a deliverable order.
  const isDeliveryOrder =
    order.orderType === "delivery" || order.fulfillment === "delivery";
  const customerAddress =
    order.deliveryAddress?.street ||
    order.deliveryAddress?.formattedAddress ||
    order.deliveryAddress?.address ||
    order.customerAddress ||
    "";
  if (isDeliveryOrder && !String(customerAddress).trim()) {
    missingFields.push("order.customer.address");
  }

  // 5. Tax / pricing
  const taxVal = order.pricing?.tax ?? order.tax;
  if (taxVal === undefined || taxVal === null || isNaN(Number(taxVal)) || Number(taxVal) < 0) {
    missingFields.push("order.pricing.tax");
  }

  const discountVal = order.pricing?.discount;
  if (
    discountVal !== undefined &&
    discountVal !== null &&
    (isNaN(Number(discountVal)) || Number(discountVal) < 0)
  ) {
    missingFields.push("order.pricing.discount");
  }

  if (missingFields.length > 0) {
    throw new PetpoojaValidationError(missingFields);
  }

  const isCod = order.paymentMethod === "cod" || order.paymentMethod === "COD";
  const restId = store.petpoojaRestId;

  return {
    // Secrets are NEVER hardcoded here. The server proxy injects live
    // credentials; empty strings mean "fill in server-side".
    app_key: creds?.appKey || "",
    app_secret: creds?.appSecret || "",
    access_token: creds?.accessToken || "",
    res_name: storeName,
    address: storeAddress,
    Contact_information: storePhone,
    restID: restId,
    OrderInfo: {
      Customer: {
        name: customerName,
        email: order.deliveryAddress?.contactEmail || order.customerEmail || order.customer?.email || "",
        address: customerAddress,
        phone: customerPhone,
      },
      Order: {
        orderID: String(orderId),
        // IST calendar date, not UTC: 00:00–05:29 IST must not send yesterday.
        preorder_date: new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Kolkata",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date()),
        minimum_prep_time: "15",
        collect_cash: isCod ? "1" : "0",
        details: order.specialInstructions || "",
      },
      OrderItem: items.map((item: any, itemIndex: number) => ({
        id: String(item.productId || item.id),
        name: String(item.productName || item.name),
        price: String(item.price ?? item.unitPrice),
        qty: String(item.quantity ?? item.qty),
        tax_inclusive: "1",
        addonitem: addonsByItemIndex.get(itemIndex) ?? [],
      })),
      Tax: [
        {
          id: "tax_gst",
          title: "GST (5%)",
          type: "P",
          price: String(taxVal),
          tax: "5.0",
        },
      ],
      Discount:
        discountVal !== undefined && discountVal !== null && Number(discountVal) > 0
          ? [
              {
                id: "disc_coupon",
                title: order.couponCode ? `Coupon ${order.couponCode}` : "Promotional Discount",
                type: "F",
                price: String(discountVal),
              },
            ]
          : [],
    },
  };
}
