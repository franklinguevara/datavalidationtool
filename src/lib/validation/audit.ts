import { z } from 'zod';

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), 'Not a date');

/** Audit log filters (P2 §6 UI): date range (UTC days, inclusive), actor text, action, target type, severity. */
export const auditQuerySchema = z.object({
  bu: z.string().trim().min(1).max(64).optional(),
  from: day.optional(),
  to: day.optional(),
  actor: z.string().trim().min(1).max(200).optional(),
  action: z.string().trim().min(1).max(100).optional(),
  targetType: z.string().trim().min(1).max(50).optional(),
  severity: z.enum(['INFO', 'HIGH']).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const AUDIT_PAGE_SIZE = 50;
