import { createPackageMatcher } from '../package-matcher'

describe('createPackageMatcher', () => {
  const match = createPackageMatcher(new Map([
    ['a', '/repo/packages/a'],
    ['a-b', '/repo/packages/a-b/'],
    ['nested', '/repo/packages/a/examples/nested'],
  ]))

  it('finds the package a file belongs to', () => {
    expect(match('/repo/packages/a/src/index.js')).toEqual({ packageName: 'a', packagePath: '/repo/packages/a' })
    expect(match('/repo/packages/a-b/index.js')).toEqual({ packageName: 'a-b', packagePath: '/repo/packages/a-b/' })
  })

  it('prefers the closest package for nested packages', () => {
    expect(match('/repo/packages/a/examples/nested/index.js')?.packageName).toBe('nested')
    expect(match('/repo/packages/a/examples/other.js')?.packageName).toBe('a')
  })

  it('returns undefined for files outside of every package', () => {
    expect(match('/repo/packages/ab/index.js')).toBeUndefined()
    expect(match('/repo/package.json')).toBeUndefined()
  })

  it('keeps the first package registered for the same path', () => {
    const matchDuplicate = createPackageMatcher(new Map([
      ['first', '/repo/pkg'],
      ['second', '/repo/pkg/'],
    ]))
    expect(matchDuplicate('/repo/pkg/index.js')?.packageName).toBe('first')
  })
})
