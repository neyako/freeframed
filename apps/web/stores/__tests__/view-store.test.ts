import { describe, expect, it } from 'vitest'

import { useViewStore } from '../view-store'

describe('useViewStore persistence migration', () => {
  it('normalizes removed sortKey values to date while preserving valid keys', async () => {
    const migrate = useViewStore.persist.getOptions().migrate
    expect(migrate).toBeDefined()

    const fromCustom = (await migrate!({ sortKey: 'custom', layout: 'list' }, 0)) as unknown as Record<string, unknown>
    expect(fromCustom.sortKey).toBe('date')
    expect(fromCustom.layout).toBe('list')

    const fromStatus = (await migrate!({ sortKey: 'status' }, 1)) as unknown as Record<string, unknown>
    expect(fromStatus.sortKey).toBe('date')

    const fromName = (await migrate!({ sortKey: 'name' }, 1)) as unknown as Record<string, unknown>
    expect(fromName.sortKey).toBe('name')
  })
})
