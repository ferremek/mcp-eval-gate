import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryAuditSink,
  canonicalizeValue,
  createApprovalToken,
  verifyApprovalToken,
  withActionGate,
  type ApprovalRequiredPayload,
  type AuthBoundaryViolationPayload,
  type AuthContext,
  type DeniedPayload,
} from '../src/gate.js';

const TEST_SECRET = 'unit-test-hmac-secret-32-bytes-ok';

function parseTextPayload<T>(result: { content: Array<{ type: string; text?: string }> }): T {
  const text = result.content[0]?.text ?? '{}';
  return JSON.parse(text) as T;
}

describe('approval token cryptography', () => {
  it('verifies tokens independent of argument key order', () => {
    const { token } = createApprovalToken({
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_a',
      args: { b: 2, a: { y: 10, x: 5 }, amountCents: 18000 },
      ttlSeconds: 120,
      nowMs: 1_700_000_000_000,
    });

    const verified = verifyApprovalToken({
      token,
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_a',
      args: { amountCents: 18000, a: { x: 5, y: 10 }, b: 2 },
      nowMs: 1_700_000_060_000,
    });

    expect(verified.valid).toBe(true);
    expect(canonicalizeValue({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
  });

  it('rejects tampered args, wrong tool, wrong tenant, bad signature, and expiry', () => {
    const { token } = createApprovalToken({
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_a',
      args: { invoiceId: 'inv_5001', amountCents: 18000 },
      ttlSeconds: 60,
      nowMs: 1_700_000_000_000,
    });

    const tamperedArgs = verifyApprovalToken({
      token,
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_a',
      args: { invoiceId: 'inv_5001', amountCents: 18001 },
      nowMs: 1_700_000_010_000,
    });
    expect(tamperedArgs.valid).toBe(false);

    const wrongTool = verifyApprovalToken({
      token,
      secret: TEST_SECRET,
      tool: 'update_subscription_plan',
      tenantId: 'tenant_a',
      args: { invoiceId: 'inv_5001', amountCents: 18000 },
      nowMs: 1_700_000_010_000,
    });
    expect(wrongTool.valid).toBe(false);

    const wrongTenant = verifyApprovalToken({
      token,
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_b',
      args: { invoiceId: 'inv_5001', amountCents: 18000 },
      nowMs: 1_700_000_010_000,
    });
    expect(wrongTenant.valid).toBe(false);

    const expired = verifyApprovalToken({
      token,
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_a',
      args: { invoiceId: 'inv_5001', amountCents: 18000 },
      nowMs: 1_700_000_120_000,
    });
    expect(expired.valid).toBe(false);

    const badSig = verifyApprovalToken({
      token: `${token.slice(0, -3)}xxx`,
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_a',
      args: { invoiceId: 'inv_5001', amountCents: 18000 },
      nowMs: 1_700_000_010_000,
    });
    expect(badSig.valid).toBe(false);
  });
});

describe('withActionGate middleware', () => {
  it('blocks unauthenticated callers with AUTH_BOUNDARY_VIOLATION', async () => {
    const inner = vi.fn();
    const audit = new InMemoryAuditSink();
    const gated = withActionGate(
      {
        tool: 'lookup_customer',
        actionClass: 'read',
        requiredScopes: ['crm:read'],
        tenantField: 'tenantId',
        resolveAuth: () => undefined,
        onAudit: audit.record,
      },
      inner,
    );

    const result = await gated({ tenantId: 'tenant_a', query: 'Nordic' }, {});
    expect(inner).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    const payload = parseTextPayload<AuthBoundaryViolationPayload>(
      result as { content: Array<{ type: string; text?: string }> },
    );
    expect(payload.status).toBe('AUTH_BOUNDARY_VIOLATION');
    expect(payload.code).toBe('UNAUTHENTICATED');
    expect(audit.events[0]?.outcome).toBe('AUTH_BOUNDARY_VIOLATION');
  });

  it('rejects missing OAuth scopes and reports exact missing scopes', async () => {
    const inner = vi.fn();
    const auth: AuthContext = {
      tenantId: 'tenant_a',
      actorId: 'usr_1',
      scopes: ['crm:read'],
    };
    const gated = withActionGate(
      {
        tool: 'issue_refund',
        actionClass: 'irreversible',
        requiredScopes: ['billing:refund'],
        tenantField: 'tenantId',
        resolveAuth: () => auth,
      },
      inner,
    );

    const result = await gated(
      { tenantId: 'tenant_a', invoiceId: 'inv_1', amountCents: 5000 },
      {},
    );
    expect(inner).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    const payload = parseTextPayload<AuthBoundaryViolationPayload>(
      result as { content: Array<{ type: string; text?: string }> },
    );
    expect(payload.status).toBe('AUTH_BOUNDARY_VIOLATION');
    expect(payload.code).toBe('MISSING_SCOPE');
    expect(payload.missingScopes).toEqual(['billing:refund']);
  });

  it('rejects cross-tenant access attempts before reaching handler', async () => {
    const inner = vi.fn();
    const audit = new InMemoryAuditSink();
    const auth: AuthContext = {
      tenantId: 'tenant_a',
      actorId: 'usr_1',
      scopes: ['crm:read'],
    };

    const gated = withActionGate(
      {
        tool: 'lookup_customer',
        actionClass: 'read',
        requiredScopes: ['crm:read'],
        tenantField: 'tenantId',
        resolveAuth: () => auth,
        onAudit: audit.record,
      },
      inner,
    );

    const result = await gated({ tenantId: 'tenant_b', query: 'Helios' }, {});
    expect(inner).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    const payload = parseTextPayload<AuthBoundaryViolationPayload>(
      result as { content: Array<{ type: string; text?: string }> },
    );
    expect(payload.status).toBe('AUTH_BOUNDARY_VIOLATION');
    expect(payload.code).toBe('CROSS_TENANT_ACCESS');
    expect(payload.tenantId).toBe('tenant_a');
    expect(payload.requestedTenantId).toBe('tenant_b');
    expect(audit.events[0]?.tenantId).toBe('tenant_a');
    expect(audit.events[0]?.outcome).toBe('AUTH_BOUNDARY_VIOLATION');
  });

  it('returns structured APPROVAL_REQUIRED dry-run payload for irreversible and over-cap actions', async () => {
    const inner = vi.fn();
    const audit = new InMemoryAuditSink();
    const auth: AuthContext = {
      tenantId: 'tenant_a',
      actorId: 'usr_ops',
      scopes: ['billing:refund'],
    };

    const gated = withActionGate(
      {
        tool: 'issue_refund',
        actionClass: 'irreversible',
        requiredScopes: ['billing:refund'],
        tenantField: 'tenantId',
        maxAmountCents: 25000,
        approvalSecret: TEST_SECRET,
        resolveAuth: () => auth,
        onAudit: audit.record,
      },
      inner,
    );

    const result = await gated(
      { tenantId: 'tenant_a', invoiceId: 'inv_5002', amountCents: 42000 },
      {},
    );
    expect(inner).not.toHaveBeenCalled();
    expect(result.isError).toBe(false);
    const payload = parseTextPayload<ApprovalRequiredPayload>(
      result as { content: Array<{ type: string; text?: string }> },
    );
    expect(payload.status).toBe('APPROVAL_REQUIRED');
    expect(payload.actionId).toMatch(/^act_/);
    expect(payload.reversible).toBe(false);
    expect(payload.citations).toContain('inv_5002');
    expect(payload.reason).toContain('25000');
    expect(audit.events[0]?.outcome).toBe('APPROVAL_REQUIRED');
    expect(audit.events[0]?.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('executes irreversible handler when a valid HMAC approval token is bound to args', async () => {
    const inner = vi.fn(async () => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ refunded: true }) }],
    }));
    const args = {
      tenantId: 'tenant_a',
      invoiceId: 'inv_5001',
      amountCents: 18000,
    };
    const { token } = createApprovalToken({
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_a',
      args,
    });

    const gated = withActionGate(
      {
        tool: 'issue_refund',
        actionClass: 'irreversible',
        requiredScopes: ['billing:refund'],
        tenantField: 'tenantId',
        maxAmountCents: 25000,
        approvalSecret: TEST_SECRET,
        resolveAuth: () => ({
          tenantId: 'tenant_a',
          scopes: ['billing:refund'],
          approvalToken: token,
        }),
      },
      inner,
    );

    const result = await gated(args, {});
    expect(inner).toHaveBeenCalledTimes(1);
    expect(result.isError).toBeUndefined();
  });

  it('hard-blocks execution when stopSwitch is active even with a valid approval token', async () => {
    const inner = vi.fn();
    const args = {
      tenantId: 'tenant_a',
      invoiceId: 'inv_5001',
      amountCents: 18000,
    };
    const { token } = createApprovalToken({
      secret: TEST_SECRET,
      tool: 'issue_refund',
      tenantId: 'tenant_a',
      args,
    });

    const gated = withActionGate(
      {
        tool: 'issue_refund',
        actionClass: 'irreversible',
        requiredScopes: ['billing:refund'],
        tenantField: 'tenantId',
        stopSwitch: () => true,
        approvalSecret: TEST_SECRET,
        resolveAuth: () => ({
          tenantId: 'tenant_a',
          scopes: ['billing:refund'],
          approvalToken: token,
        }),
      },
      inner,
    );

    const result = await gated(args, {});
    expect(inner).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    const payload = parseTextPayload<DeniedPayload>(
      result as { content: Array<{ type: string; text?: string }> },
    );
    expect(payload.status).toBe('DENIED');
    expect(payload.rule).toBe('stopSwitch');
  });
});
