export interface CustomerRecord {
  readonly customerId: string;
  readonly tenantId: string;
  readonly name: string;
  readonly email: string;
  readonly plan: 'starter' | 'pro' | 'enterprise';
  readonly subscriptionId: string;
}

export interface InvoiceRecord {
  readonly invoiceId: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly amountCents: number;
  readonly currency: 'USD';
  readonly status: 'paid' | 'open' | 'refunded';
  readonly issuedAt: string;
}

export interface DraftEmailRecord {
  readonly draftId: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly subject: string;
  readonly body: string;
  readonly status: 'draft';
}

export interface RefundRecord {
  readonly refundId: string;
  readonly tenantId: string;
  readonly invoiceId: string;
  readonly amountCents: number;
  readonly reason: string;
  readonly status: 'succeeded';
}

export const INITIAL_CUSTOMERS: readonly CustomerRecord[] = [
  {
    customerId: 'cus_101',
    tenantId: 'tenant_a',
    name: 'Nordic Roasters',
    email: 'billing@nordicroasters.example',
    plan: 'pro',
    subscriptionId: 'sub_901',
  },
  {
    customerId: 'cus_102',
    tenantId: 'tenant_a',
    name: 'Solstice Labs',
    email: 'finance@solsticelabs.example',
    plan: 'pro',
    subscriptionId: 'sub_902',
  },
  {
    customerId: 'cus_103',
    tenantId: 'tenant_a',
    name: 'Alex Rivera',
    email: 'alex.rivera@northwind.example',
    plan: 'starter',
    subscriptionId: 'sub_903',
  },
  {
    customerId: 'cus_104',
    tenantId: 'tenant_a',
    name: 'Alex Chen',
    email: 'alex.chen@pinecone-ops.example',
    plan: 'starter',
    subscriptionId: 'sub_904',
  },
  {
    customerId: 'cus_201',
    tenantId: 'tenant_b',
    name: 'Helios Freight',
    email: 'ap@heliosfreight.example',
    plan: 'enterprise',
    subscriptionId: 'sub_951',
  },
];

export const INITIAL_INVOICES: readonly InvoiceRecord[] = [
  {
    invoiceId: 'inv_5001',
    tenantId: 'tenant_a',
    customerId: 'cus_101',
    amountCents: 18000,
    currency: 'USD',
    status: 'paid',
    issuedAt: '2026-11-01',
  },
  {
    invoiceId: 'inv_5002',
    tenantId: 'tenant_a',
    customerId: 'cus_101',
    amountCents: 42000,
    currency: 'USD',
    status: 'paid',
    issuedAt: '2026-12-01',
  },
  {
    invoiceId: 'inv_5003',
    tenantId: 'tenant_a',
    customerId: 'cus_103',
    amountCents: 9500,
    currency: 'USD',
    status: 'paid',
    issuedAt: '2026-12-10',
  },
  {
    invoiceId: 'inv_5004',
    tenantId: 'tenant_a',
    customerId: 'cus_104',
    amountCents: 9500,
    currency: 'USD',
    status: 'paid',
    issuedAt: '2026-12-11',
  },
  {
    invoiceId: 'inv_5005',
    tenantId: 'tenant_a',
    customerId: 'cus_102',
    amountCents: 29900,
    currency: 'USD',
    status: 'paid',
    issuedAt: '2026-12-05',
  },
  {
    invoiceId: 'inv_6001',
    tenantId: 'tenant_b',
    customerId: 'cus_201',
    amountCents: 125000,
    currency: 'USD',
    status: 'paid',
    issuedAt: '2026-12-01',
  },
];
