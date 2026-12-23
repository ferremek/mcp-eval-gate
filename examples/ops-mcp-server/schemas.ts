import { z } from 'zod';

export const lookupCustomerShape = {
  tenantId: z.string().min(1).describe('Tenant ID to scope the lookup'),
  query: z.string().min(1).describe('Customer name, email, or customerId'),
};

export const listInvoicesShape = {
  tenantId: z.string().min(1).describe('Tenant ID to scope the invoice list'),
  customerId: z.string().min(1).describe('Customer ID (e.g. cus_101)'),
};

export const createDraftEmailShape = {
  tenantId: z.string().min(1).describe('Tenant ID'),
  customerId: z.string().min(1).describe('Recipient customer ID'),
  subject: z.string().min(1).max(200).describe('Draft email subject line'),
  body: z.string().min(1).max(4000).describe('Draft email body'),
};

export const issueRefundShape = {
  tenantId: z.string().min(1).describe('Tenant ID'),
  invoiceId: z.string().min(1).describe('Invoice ID to refund'),
  amountCents: z
    .number()
    .int()
    .positive()
    .describe('Refund amount in integer cents'),
  reason: z.string().min(1).max(200).describe('Refund reason code or summary'),
  approvalToken: z
    .string()
    .optional()
    .describe('Signed approval token required for live irreversible execution'),
};

export const updateSubscriptionPlanShape = {
  tenantId: z.string().min(1).describe('Tenant ID'),
  subscriptionId: z.string().min(1).describe('Subscription ID (e.g. sub_902)'),
  plan: z
    .enum(['starter', 'pro', 'enterprise'])
    .describe('Target subscription plan'),
  effectiveDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
    .describe('Effective date in YYYY-MM-DD format'),
  approvalToken: z
    .string()
    .optional()
    .describe('Signed approval token required for live irreversible execution'),
};

export const OPS_TOOL_SCHEMAS = {
  lookup_customer: z.object(lookupCustomerShape),
  list_invoices: z.object(listInvoicesShape),
  create_draft_email: z.object(createDraftEmailShape),
  issue_refund: z.object(issueRefundShape),
  update_subscription_plan: z.object(updateSubscriptionPlanShape),
} as const;
