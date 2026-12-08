import { z } from 'zod';
import { BU_ROLES } from '@/lib/authz/permissions';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = z.string().trim().min(1).max(64);

/** A person to add: an Entra directory user (by object ID), or a user DVT already knows. */
export const personSchema = z.union([
  z.object({ entraOid: z.string().trim().regex(GUID, 'Not an Entra object ID').transform((s) => s.toLowerCase()) }),
  z.object({ userId: id }),
]);
export type PersonInput = z.infer<typeof personSchema>;

const memberRole = z.enum(BU_ROLES.filter((r) => r !== 'OWNER') as ['ADMIN', 'MAINTAINER', 'READER']);

export const memberAddSchema = z.intersection(
  personSchema,
  z.object({ role: memberRole, projectIds: z.array(id).max(500).optional() }),
);

export const memberPatchSchema = z
  .object({ role: memberRole.optional(), projectIds: z.array(id).max(500).optional() })
  .refine((v) => v.role !== undefined || v.projectIds !== undefined, 'Give a role or project assignments');

export const directoryQuerySchema = z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(100) });

const slug = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lowercase letters, digits and single hyphens');

export const buCreateSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: slug.optional(),
  description: z.string().trim().max(1000).nullish(),
  owner: personSchema,
});

export const buPatchSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(1000).nullish(),
    archived: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export const ownerTransferSchema = z.intersection(personSchema, z.object({ previousOwner: z.enum(['ADMIN', 'REMOVE']).default('ADMIN') }));

export const projectMoveSchema = z.object({ buId: id });

export const userPatchSchema = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) });

export const systemAdminTransferSchema = personSchema;

/** URL slug from a BU name ("Finance IT" → "finance-it"). */
export function slugify(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'bu'
  );
}
