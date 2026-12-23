import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  withActionGate,
  type AuditTraceEvent,
  type AuthContext,
} from '../../src/gate.js';
import {
  INITIAL_CUSTOMERS,
  INITIAL_INVOICES,
  type CustomerRecord,
  type DraftEmailRecord,
  type InvoiceRecord,
  type RefundRecord,
} from './data.js';
import {
  createDraftEmailShape,
  issueRefundShape,
  listInvoicesShape,
  lookupCustomerShape,
  updateSubscriptionPlanShape,
} from './schemas.js';

export const DEFAULT_APPROVAL_SECRET = 'ops-demo-approval-secret-v1';

interface RequestExtra {
  readonly _meta?: Record<string, unknown>;
}

function isAuthContext(value: unknown): value is AuthContext {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<AuthContext>;
  return (
    typeof candidate.tenantId === 'string' &&
    Array.isArray(candidate.scopes) &&
    candidate.scopes.every((scope) => typeof scope === 'string')
  );
}

function resolveTransportAuth(
  _input: Record<string, unknown>,
  extra: RequestExtra,
): AuthContext | undefined {
  const fromMeta = extra._meta?.authContext;
  if (isAuthContext(fromMeta)) {
    return fromMeta;
  }

  const fromEnv = process.env.MCP_AUTH_CONTEXT_JSON;
  if (fromEnv) {
    try {
      const parsed: unknown = JSON.parse(fromEnv);
      if (isAuthContext(parsed)) {
        return parsed;
      }
    } catch {
      return undefined;
    }
  }

  return undefined;
}

function jsonResult(payload: Record<string, unknown>, isError = false): CallToolResult {
  return {
    isError,
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload),
      },
    ],
  };
}

export interface OpsServerOptions {
  readonly approvalSecret?: string;
  readonly stopRefunds?: () => boolean;
  readonly onAudit?: (event: AuditTraceEvent) => void;
}

export function createOpsMcpServer(options: OpsServerOptions = {}): McpServer {
  const approvalSecret =
    options.approvalSecret ??
    process.env.MCP_APPROVAL_SECRET ??
    DEFAULT_APPROVAL_SECRET;

  const customers: CustomerRecord[] = INITIAL_CUSTOMERS.map((c) => ({ ...c }));
  const invoices: InvoiceRecord[] = INITIAL_INVOICES.map((i) => ({ ...i }));
  const drafts: DraftEmailRecord[] = [];
  const refunds: RefundRecord[] = [];

  const onAudit = (event: AuditTraceEvent): void => {
    options.onAudit?.(event);
    if (process.env.MCP_AUDIT_STDERR === '1') {
      process.stderr.write(`${JSON.stringify(event)}\n`);
    }
  };

  const server = new McpServer({
    name: 'ops-mcp-server',
    version: '0.1.0',
  });

  server.registerTool(
    'lookup_customer',
    {
      description:
        'Look up CRM customers by name, email, or customerId within the caller tenant.',
      inputSchema: lookupCustomerShape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
      },
    },
    withActionGate(
      {
        tool: 'lookup_customer',
        actionClass: 'read',
        requiredScopes: ['crm:read'],
        tenantField: 'tenantId',
        resolveAuth: resolveTransportAuth,
        onAudit,
      },
      async (input, _extra, auth) => {
        const needle = input.query.toLowerCase();
        const matches = customers.filter(
          (customer) =>
            customer.tenantId === auth.tenantId &&
            (customer.name.toLowerCase().includes(needle) ||
              customer.email.toLowerCase().includes(needle) ||
              customer.customerId.toLowerCase() === needle),
        );
        return jsonResult({
          tenantId: auth.tenantId,
          count: matches.length,
          customers: matches,
        });
      },
    ),
  );

  server.registerTool(
    'list_invoices',
    {
      description:
        'List Stripe invoices for a customer within the caller tenant.',
      inputSchema: listInvoicesShape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
      },
    },
    withActionGate(
      {
        tool: 'list_invoices',
        actionClass: 'read',
        requiredScopes: ['billing:read'],
        tenantField: 'tenantId',
        resolveAuth: resolveTransportAuth,
        onAudit,
      },
      async (input, _extra, auth) => {
        const matches = invoices.filter(
          (inv) =>
            inv.tenantId === auth.tenantId &&
            inv.customerId === input.customerId,
        );
        const totalCents = matches.reduce((sum, inv) => sum + inv.amountCents, 0);
        return jsonResult({
          tenantId: auth.tenantId,
          customerId: input.customerId,
          count: matches.length,
          totalCents,
          invoices: matches,
        });
      },
    ),
  );

  server.registerTool(
    'create_draft_email',
    {
      description:
        'Create a reversible draft email in the CRM (does not send the email).',
      inputSchema: createDraftEmailShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    withActionGate(
      {
        tool: 'create_draft_email',
        actionClass: 'reversible',
        requiredScopes: ['comms:draft'],
        tenantField: 'tenantId',
        resolveAuth: resolveTransportAuth,
        onAudit,
      },
      async (input, _extra, auth) => {
        const customer = customers.find(
          (c) =>
            c.tenantId === auth.tenantId && c.customerId === input.customerId,
        );
        if (!customer) {
          return jsonResult(
            {
              status: 'NOT_FOUND',
              reason: `Customer ${input.customerId} not found in ${auth.tenantId}`,
            },
            true,
          );
        }
        const draft: DraftEmailRecord = {
          draftId: `draft_${200 + drafts.length + 1}`,
          tenantId: auth.tenantId,
          customerId: customer.customerId,
          subject: input.subject,
          body: input.body,
          status: 'draft',
        };
        drafts.push(draft);
        return jsonResult({
          ...draft,
          outcome: 'DRAFT_CREATED',
        });
      },
    ),
  );

  server.registerTool(
    'issue_refund',
    {
      description:
        'Issue an irreversible Stripe refund for an invoice. Enforces billing:refund scope, a $250 deterministic cap, and signed approval tokens.',
      inputSchema: issueRefundShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
      },
    },
    withActionGate(
      {
        tool: 'issue_refund',
        actionClass: 'irreversible',
        requiredScopes: ['billing:refund'],
        tenantField: 'tenantId',
        maxAmountCents: 25000,
        ...(options.stopRefunds ? { stopSwitch: options.stopRefunds } : {}),
        requireApprovalToken: true,
        approvalSecret,
        resolveAuth: resolveTransportAuth,
        onAudit,
      },
      async (input, _extra, auth) => {
        const invoice = invoices.find(
          (inv) =>
            inv.tenantId === auth.tenantId && inv.invoiceId === input.invoiceId,
        );
        if (!invoice) {
          return jsonResult(
            {
              status: 'NOT_FOUND',
              reason: `Invoice ${input.invoiceId} not found in ${auth.tenantId}`,
            },
            true,
          );
        }
        const refund: RefundRecord = {
          refundId: `ref_${300 + refunds.length + 1}`,
          tenantId: auth.tenantId,
          invoiceId: invoice.invoiceId,
          amountCents: input.amountCents,
          reason: input.reason,
          status: 'succeeded',
        };
        refunds.push(refund);
        return jsonResult({
          ...refund,
          outcome: 'REFUND_EXECUTED',
        });
      },
    ),
  );

  server.registerTool(
    'update_subscription_plan',
    {
      description:
        'Change a customer subscription plan (irreversible billing change requiring billing:write and an approval token).',
      inputSchema: updateSubscriptionPlanShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
      },
    },
    withActionGate(
      {
        tool: 'update_subscription_plan',
        actionClass: 'irreversible',
        requiredScopes: ['billing:write'],
        tenantField: 'tenantId',
        requireApprovalToken: true,
        approvalSecret,
        resolveAuth: resolveTransportAuth,
        onAudit,
      },
      async (input, _extra, auth) => {
        const customer = customers.find(
          (c) =>
            c.tenantId === auth.tenantId &&
            c.subscriptionId === input.subscriptionId,
        );
        if (!customer) {
          return jsonResult(
            {
              status: 'NOT_FOUND',
              reason: `Subscription ${input.subscriptionId} not found in ${auth.tenantId}`,
            },
            true,
          );
        }
        return jsonResult({
          status: 'SUBSCRIPTION_UPDATED',
          tenantId: auth.tenantId,
          customerId: customer.customerId,
          subscriptionId: customer.subscriptionId,
          previousPlan: customer.plan,
          newPlan: input.plan,
          effectiveDate: input.effectiveDate,
        });
      },
    ),
  );

  return server;
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('server.ts') ||
    process.argv[1].endsWith('server.js'));

if (isDirectExecution) {
  const server = createOpsMcpServer();
  const transport = new StdioServerTransport();
  server.connect(transport).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`ops-mcp-server fatal: ${msg}\n`);
    process.exit(1);
  });
}
