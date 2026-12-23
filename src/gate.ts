import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export type ActionClass = 'read' | 'reversible' | 'irreversible';

export type GateOutcome =
  | 'ALLOWED'
  | 'APPROVAL_REQUIRED'
  | 'AUTH_BOUNDARY_VIOLATION'
  | 'DENIED';

export interface AuthContext {
  readonly tenantId: string;
  readonly actorId?: string;
  readonly scopes: readonly string[];
  readonly approvalToken?: string;
}

export interface RulePassResult {
  readonly ok: true;
  readonly rule: string;
}

export interface RuleFailResult {
  readonly ok: false;
  readonly rule: string;
  readonly outcome: 'APPROVAL_REQUIRED' | 'DENIED';
  readonly reason: string;
}

export type RuleResult = RulePassResult | RuleFailResult;

export interface GateRule<TInput extends Record<string, unknown>> {
  readonly name: string;
  evaluate(input: TInput, auth: AuthContext): RuleResult | Promise<RuleResult>;
}

export interface AuthBoundaryViolationPayload {
  readonly status: 'AUTH_BOUNDARY_VIOLATION';
  readonly code: 'UNAUTHENTICATED' | 'MISSING_SCOPE' | 'CROSS_TENANT_ACCESS';
  readonly tool: string;
  readonly actionClass: ActionClass;
  readonly reason: string;
  readonly missingScopes?: readonly string[];
  readonly tenantId?: string;
  readonly requestedTenantId?: string;
}

export interface ApprovalRequiredPayload {
  readonly status: 'APPROVAL_REQUIRED';
  readonly actionId: string;
  readonly tool: string;
  readonly actionClass: ActionClass;
  readonly args: Record<string, unknown>;
  readonly argsHash: string;
  readonly reason: string;
  readonly reversible: boolean;
  readonly citations: readonly string[];
}

export interface DeniedPayload {
  readonly status: 'DENIED';
  readonly tool: string;
  readonly actionClass: ActionClass;
  readonly rule: string;
  readonly reason: string;
}

export type GateBlockedPayload =
  | AuthBoundaryViolationPayload
  | ApprovalRequiredPayload
  | DeniedPayload;

export interface AuditRuleTrace {
  readonly rule: string;
  readonly passed: boolean;
  readonly reason?: string;
}

export interface AuditTraceEvent {
  readonly timestamp: string;
  readonly tool: string;
  readonly actionClass: ActionClass;
  readonly tenantId?: string;
  readonly actorId?: string;
  readonly outcome: GateOutcome;
  readonly ruleResults: readonly AuditRuleTrace[];
  readonly latencyMs: number;
  readonly actionId?: string;
  readonly reason?: string;
}

export interface ApprovalTokenClaims {
  readonly actionId: string;
  readonly tool: string;
  readonly tenantId: string;
  readonly argsHash: string;
  readonly exp: number;
  readonly issuedBy?: string;
}

export type ApprovalVerificationResult =
  | { readonly valid: true; readonly claims?: ApprovalTokenClaims }
  | { readonly valid: false; readonly reason: string };

export interface ActionGateConfig<
  TInput extends Record<string, unknown>,
  TExtra = unknown,
> {
  readonly tool: string;
  readonly actionClass: ActionClass;
  readonly requiredScopes?: readonly string[];
  readonly tenantField?: keyof TInput & string;
  readonly rules?: readonly GateRule<TInput>[];
  readonly maxAmountCents?: number;
  readonly amountField?: keyof TInput & string;
  readonly stopSwitch?: () => boolean | Promise<boolean>;
  readonly requireApprovalToken?: boolean;
  readonly approvalSecret?: string;
  readonly verifyApproval?: (params: {
    token: string;
    tool: string;
    tenantId: string;
    args: Record<string, unknown>;
  }) =>
    | boolean
    | ApprovalVerificationResult
    | Promise<boolean | ApprovalVerificationResult>;
  readonly approvalTokenField?: keyof TInput & string;
  readonly extractCitations?: (input: TInput) => readonly string[];
  readonly resolveAuth: (
    input: Readonly<Record<string, unknown>>,
    extra: TExtra,
  ) => AuthContext | undefined | Promise<AuthContext | undefined>;
  readonly onAudit?: (event: AuditTraceEvent) => void | Promise<void>;
}

export type GatedToolHandler<
  TInput extends Record<string, unknown>,
  TExtra = unknown,
> = (input: TInput, extra: TExtra) => Promise<CallToolResult>;

export type InnerToolHandler<
  TInput extends Record<string, unknown>,
  TExtra = unknown,
> = (
  input: TInput,
  extra: TExtra,
  auth: AuthContext,
) => CallToolResult | Promise<CallToolResult>;

/**
 * Deterministic JSON serialization with sorted object keys so approval token
 * hashes are invariant to key insertion order.
 */
export function canonicalizeValue(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  const entries = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalizeValue(record[key])}`,
  );
  return `{${entries.join(',')}}`;
}

export function stripField(
  input: Record<string, unknown>,
  fieldToStrip: string,
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key !== fieldToStrip && value !== undefined) {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

export function hashToolArgs(args: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalizeValue(args)).digest('hex');
}

export function createApprovalToken(params: {
  readonly secret: string;
  readonly tool: string;
  readonly tenantId: string;
  readonly args: Record<string, unknown>;
  readonly actionId?: string;
  readonly ttlSeconds?: number;
  readonly issuedBy?: string;
  readonly nowMs?: number;
}): { readonly token: string; readonly claims: ApprovalTokenClaims } {
  const nowMs = params.nowMs ?? Date.now();
  const ttlSeconds = params.ttlSeconds ?? 300;
  const cleanedArgs = stripField(params.args, 'approvalToken');
  const claims: ApprovalTokenClaims = {
    actionId: params.actionId ?? `act_${randomUUID().slice(0, 12)}`,
    tool: params.tool,
    tenantId: params.tenantId,
    argsHash: hashToolArgs(cleanedArgs),
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
    ...(params.issuedBy ? { issuedBy: params.issuedBy } : {}),
  };

  const payloadB64 = Buffer.from(canonicalizeValue(claims), 'utf8').toString(
    'base64url',
  );
  const sig = createHmac('sha256', params.secret)
    .update(payloadB64)
    .digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    claims,
  };
}

export function verifyApprovalToken(params: {
  readonly token: string;
  readonly secret: string;
  readonly tool: string;
  readonly tenantId: string;
  readonly args: Record<string, unknown>;
  readonly nowMs?: number;
}): ApprovalVerificationResult {
  const parts = params.token.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Malformed approval token format' };
  }
  const [payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) {
    return { valid: false, reason: 'Malformed approval token segments' };
  }

  const expectedSig = createHmac('sha256', params.secret)
    .update(payloadB64)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'Invalid approval token signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'Unreadable approval token payload' };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { valid: false, reason: 'Invalid approval token claims' };
  }
  const claims = parsed as Partial<ApprovalTokenClaims>;
  if (
    typeof claims.actionId !== 'string' ||
    typeof claims.tool !== 'string' ||
    typeof claims.tenantId !== 'string' ||
    typeof claims.argsHash !== 'string' ||
    typeof claims.exp !== 'number'
  ) {
    return { valid: false, reason: 'Incomplete approval token claims' };
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (claims.exp < nowSec) {
    return { valid: false, reason: 'Approval token has expired' };
  }
  if (claims.tool !== params.tool) {
    return {
      valid: false,
      reason: `Approval token bound to tool "${claims.tool}", not "${params.tool}"`,
    };
  }
  if (claims.tenantId !== params.tenantId) {
    return {
      valid: false,
      reason: 'Approval token tenant does not match caller tenant',
    };
  }

  const cleanedArgs = stripField(params.args, 'approvalToken');
  const expectedHash = hashToolArgs(cleanedArgs);
  if (claims.argsHash !== expectedHash) {
    return {
      valid: false,
      reason: 'Approval token arguments hash mismatch',
    };
  }

  return {
    valid: true,
    claims: {
      actionId: claims.actionId,
      tool: claims.tool,
      tenantId: claims.tenantId,
      argsHash: claims.argsHash,
      exp: claims.exp,
      ...(typeof claims.issuedBy === 'string'
        ? { issuedBy: claims.issuedBy }
        : {}),
    },
  };
}

export function maxAmountCents<TInput extends Record<string, unknown>>(
  limitCents: number,
  field = 'amountCents',
  onExceed: 'APPROVAL_REQUIRED' | 'DENIED' = 'APPROVAL_REQUIRED',
): GateRule<TInput> {
  return {
    name: `maxAmountCents:${limitCents}`,
    evaluate(input: TInput): RuleResult {
      const value = input[field];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return {
          ok: false,
          rule: `maxAmountCents:${limitCents}`,
          outcome: 'DENIED',
          reason: `Field "${field}" must be a finite numeric amount in cents`,
        };
      }
      if (value > limitCents) {
        return {
          ok: false,
          rule: `maxAmountCents:${limitCents}`,
          outcome: onExceed,
          reason: `Amount ${value} cents exceeds deterministic limit of ${limitCents} cents`,
        };
      }
      return { ok: true, rule: `maxAmountCents:${limitCents}` };
    },
  };
}

export function stopSwitch<TInput extends Record<string, unknown>>(
  isStopped: () => boolean | Promise<boolean>,
  reason = 'Emergency stop switch is active for this tool',
): GateRule<TInput> {
  return {
    name: 'stopSwitch',
    async evaluate(): Promise<RuleResult> {
      const stopped = await isStopped();
      if (stopped) {
        return {
          ok: false,
          rule: 'stopSwitch',
          outcome: 'DENIED',
          reason,
        };
      }
      return { ok: true, rule: 'stopSwitch' };
    },
  };
}

export class InMemoryAuditSink {
  private readonly _events: AuditTraceEvent[] = [];

  readonly record = (event: AuditTraceEvent): void => {
    this._events.push(event);
  };

  get events(): readonly AuditTraceEvent[] {
    return this._events;
  }

  clear(): void {
    this._events.length = 0;
  }
}

function defaultExtractCitations(input: Record<string, unknown>): string[] {
  const citations: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (
      typeof value === 'string' &&
      (key.endsWith('Id') || key.endsWith('_id') || key === 'id') &&
      key !== 'tenantId' &&
      value.trim().length > 0
    ) {
      citations.push(value.trim());
    }
  }
  return citations;
}

function toToolResult(payload: GateBlockedPayload, isError: boolean): CallToolResult {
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

export function withActionGate<
  TInput extends Record<string, unknown>,
  TExtra = unknown,
>(
  config: ActionGateConfig<TInput, TExtra>,
  handler: InnerToolHandler<TInput, TExtra>,
): GatedToolHandler<TInput, TExtra> {
  const approvalTokenField = config.approvalTokenField ?? 'approvalToken';
  const requireApprovalForClass =
    config.requireApprovalToken ?? config.actionClass === 'irreversible';

  const compiledRules: GateRule<TInput>[] = [];
  if (config.stopSwitch) {
    compiledRules.push(stopSwitch<TInput>(config.stopSwitch));
  }
  if (config.maxAmountCents !== undefined) {
    compiledRules.push(
      maxAmountCents<TInput>(
        config.maxAmountCents,
        config.amountField ?? 'amountCents',
      ),
    );
  }
  if (config.rules) {
    compiledRules.push(...config.rules);
  }

  return async (input: TInput, extra: TExtra): Promise<CallToolResult> => {
    const startNs = process.hrtime.bigint();
    const ruleResults: AuditRuleTrace[] = [];

    const emitAudit = async (params: {
      outcome: GateOutcome;
      auth?: AuthContext;
      actionId?: string;
      reason?: string;
    }): Promise<void> => {
      if (!config.onAudit) return;
      const elapsedMs =
        Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const event: AuditTraceEvent = {
        timestamp: new Date().toISOString(),
        tool: config.tool,
        actionClass: config.actionClass,
        ...(params.auth ? { tenantId: params.auth.tenantId } : {}),
        ...(params.auth?.actorId ? { actorId: params.auth.actorId } : {}),
        outcome: params.outcome,
        ruleResults,
        latencyMs: Math.round(elapsedMs * 100) / 100,
        ...(params.actionId ? { actionId: params.actionId } : {}),
        ...(params.reason ? { reason: params.reason } : {}),
      };
      await config.onAudit(event);
    };

    const auth = await config.resolveAuth(input, extra);
    if (!auth || !auth.tenantId) {
      const reason = 'Caller authentication context is missing';
      ruleResults.push({ rule: 'auth:present', passed: false, reason });
      await emitAudit({ outcome: 'AUTH_BOUNDARY_VIOLATION', reason });
      return toToolResult(
        {
          status: 'AUTH_BOUNDARY_VIOLATION',
          code: 'UNAUTHENTICATED',
          tool: config.tool,
          actionClass: config.actionClass,
          reason,
        },
        true,
      );
    }
    ruleResults.push({ rule: 'auth:present', passed: true });

    const requiredScopes = config.requiredScopes ?? [];
    if (requiredScopes.length > 0) {
      const granted = new Set(auth.scopes);
      const missingScopes = requiredScopes.filter((scope) => !granted.has(scope));
      if (missingScopes.length > 0) {
        const reason = `Missing required scope(s): ${missingScopes.join(', ')}`;
        ruleResults.push({ rule: 'auth:scopes', passed: false, reason });
        await emitAudit({ outcome: 'AUTH_BOUNDARY_VIOLATION', auth, reason });
        return toToolResult(
          {
            status: 'AUTH_BOUNDARY_VIOLATION',
            code: 'MISSING_SCOPE',
            tool: config.tool,
            actionClass: config.actionClass,
            reason,
            missingScopes,
            tenantId: auth.tenantId,
          },
          true,
        );
      }
      ruleResults.push({ rule: 'auth:scopes', passed: true });
    }

    if (config.tenantField) {
      const requestedTenant = input[config.tenantField];
      if (
        typeof requestedTenant !== 'string' ||
        requestedTenant !== auth.tenantId
      ) {
        const requestedLabel =
          typeof requestedTenant === 'string' ? requestedTenant : '<missing>';
        const reason = `Cross-tenant access denied: token tenant "${auth.tenantId}" cannot access tenant "${requestedLabel}"`;
        ruleResults.push({ rule: 'auth:tenant_isolation', passed: false, reason });
        await emitAudit({ outcome: 'AUTH_BOUNDARY_VIOLATION', auth, reason });
        return toToolResult(
          {
            status: 'AUTH_BOUNDARY_VIOLATION',
            code: 'CROSS_TENANT_ACCESS',
            tool: config.tool,
            actionClass: config.actionClass,
            reason,
            tenantId: auth.tenantId,
            requestedTenantId: requestedLabel,
          },
          true,
        );
      }
      ruleResults.push({ rule: 'auth:tenant_isolation', passed: true });
    }

    const escalationReasons: string[] = [];
    for (const rule of compiledRules) {
      const result = await rule.evaluate(input, auth);
      if (result.ok) {
        ruleResults.push({ rule: result.rule, passed: true });
        continue;
      }
      ruleResults.push({
        rule: result.rule,
        passed: false,
        reason: result.reason,
      });
      if (result.outcome === 'DENIED') {
        await emitAudit({
          outcome: 'DENIED',
          auth,
          reason: result.reason,
        });
        return toToolResult(
          {
            status: 'DENIED',
            tool: config.tool,
            actionClass: config.actionClass,
            rule: result.rule,
            reason: result.reason,
          },
          true,
        );
      }
      escalationReasons.push(result.reason);
    }

    const needsApproval = requireApprovalForClass || escalationReasons.length > 0;
    if (needsApproval) {
      const cleanedArgs = stripField(input, approvalTokenField);
      const rawInputToken = input[approvalTokenField];
      const token =
        auth.approvalToken ??
        (typeof rawInputToken === 'string' && rawInputToken.length > 0
          ? rawInputToken
          : undefined);

      let approvalValid = false;
      let tokenFailureReason: string | undefined;

      if (token) {
        if (config.verifyApproval) {
          const check = await config.verifyApproval({
            token,
            tool: config.tool,
            tenantId: auth.tenantId,
            args: cleanedArgs,
          });
          if (typeof check === 'boolean') {
            approvalValid = check;
            if (!check) {
              tokenFailureReason = 'Approval token verification failed';
            }
          } else {
            approvalValid = check.valid;
            if (!check.valid) {
              tokenFailureReason = check.reason;
            }
          }
        } else if (config.approvalSecret) {
          const verified = verifyApprovalToken({
            token,
            secret: config.approvalSecret,
            tool: config.tool,
            tenantId: auth.tenantId,
            args: cleanedArgs,
          });
          approvalValid = verified.valid;
          if (!verified.valid) {
            tokenFailureReason = verified.reason;
          }
        } else {
          tokenFailureReason =
            'Server has no approvalSecret or verifyApproval callback configured';
        }
      }

      if (!approvalValid) {
        const actionId = `act_${randomUUID().slice(0, 12)}`;
        const baseReason =
          escalationReasons.length > 0
            ? escalationReasons.join('; ')
            : `Action "${config.tool}" is ${config.actionClass} and requires explicit approval`;
        const reason = tokenFailureReason
          ? `${baseReason} (${tokenFailureReason})`
          : baseReason;

        ruleResults.push({
          rule: 'gate:approval_token',
          passed: false,
          reason,
        });

        const citations = config.extractCitations
          ? config.extractCitations(input)
          : defaultExtractCitations(cleanedArgs);

        await emitAudit({
          outcome: 'APPROVAL_REQUIRED',
          auth,
          actionId,
          reason,
        });

        return toToolResult(
          {
            status: 'APPROVAL_REQUIRED',
            actionId,
            tool: config.tool,
            actionClass: config.actionClass,
            args: cleanedArgs,
            argsHash: hashToolArgs(cleanedArgs),
            reason,
            reversible: config.actionClass !== 'irreversible',
            citations,
          },
          false,
        );
      }

      ruleResults.push({ rule: 'gate:approval_token', passed: true });
    }

    const result = await handler(input, extra, auth);
    await emitAudit({ outcome: 'ALLOWED', auth });
    return result;
  };
}
