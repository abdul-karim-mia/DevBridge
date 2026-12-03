import { z } from 'zod';
export const diagnosticsFilter = z
  .object({
    path: z.string().min(1).max(1024).optional(),
    severity: z.enum(['error', 'warning', 'information', 'hint']).optional(),
    source: z.string().min(1).max(100).optional(),
  })
  .strict();
export type DiagnosticsFilter = z.infer<typeof diagnosticsFilter>;
