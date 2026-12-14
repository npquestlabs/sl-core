import z from 'zod'
import { LocalUserSchema } from '../schemas/user.schema'

export type LocalUser = z.infer<typeof LocalUserSchema>

export type PaginatedResponse<T> = {
  data: T[]
  meta: {
    limit: number
    page: number
    total: number
  }
}

export type StaffSummary = {
  totalComplexes: number
  totalUnits: number
  activeTenants: number
  unitsWithExpiredLeases: number
  pendingMaintenanceRequests: number
  leasesInArrears: number
  totalArrears: string // money as a 2-decimal string
}
