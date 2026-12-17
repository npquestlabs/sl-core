import { z } from 'zod'
import { PaginationSchema } from './extras.schema'

export const NotificationsQuerySchema = PaginationSchema.pick({
  limit: true,
  page: true,
}).extend({
  /** "true": only the ones not read yet */
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
})
export type NotificationsQuery = z.infer<typeof NotificationsQuerySchema>
